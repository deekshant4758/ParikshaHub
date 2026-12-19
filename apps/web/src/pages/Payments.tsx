import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BadgeCheck,
  Banknote,
  CircleDollarSign,
  Clock3,
  CreditCard,
  IndianRupee,
  Landmark,
  LockKeyhole,
  ReceiptText,
  RefreshCw,
  Search,
  ShieldCheck,
  Wallet,
  X,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, qs } from '../lib/api';
import { can, useAuth } from '../lib/auth';
import { cn, fmtDateTime, fmtNumber, inr, statusTone, titleCase } from '../lib/format';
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

  const appliedTotal = useMemo(
    () => rows.filter((r) => r.status === 'paid').reduce((sum, r) => sum + Number(r.amount_paise || 0), 0),
    [rows],
  );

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
        setCheckoutInfo({ applicantId: row.applicant_id, gatewayPaymentId: res.gatewayPaymentId ?? '—', callbackUrl: res.callbackUrl ?? '/api/payments/gateway/callback' });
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
        <PageHeader eyebrow={<><IndianRupee className="size-4" /> Fee ledger</>} title="Payments" description="Fee collection, waivers and gateway status." />
        <Card className="mt-8 rounded-2xl">
          <EmptyState
            className="py-16"
            icon={<LockKeyhole className="size-5" />}
            title="Payments are restricted to finance roles"
            description="Your account does not have permission to view the fee ledger. Sign in as admin, controller or finance to collect fees and inspect gateway references."
            action={
              <Link to="/app/operations">
                <Button variant="outline" size="sm" className="rounded-lg">
                  Back to operations overview <ArrowRight className="size-3.5" />
                </Button>
              </Link>
            }
          />
        </Card>
      </AppPage>
    );
  }

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <IndianRupee className="size-4" /> Fee ledger
          </>
        }
        title="Payments"
        description="Fee collection, waivers and gateway status. Every retry lands on the same payment record."
        actions={
          <Button variant="outline" className="rounded-xl" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={cn('size-4', loading && 'animate-spin')} /> Refresh ledger
          </Button>
        }
      />

      <div className="grid mt-6 gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Fees confirmed"
          value={fmtNumber(confirmed)}
          icon={<BadgeCheck className="size-4" />}
          tone="success"
          hint={<><span className="font-medium text-emerald-700">{fmtNumber(total)}</span> candidates in the fee ledger</>}
        />
        <StatCard
          label="Collected online"
          value={inr(appliedTotal)}
          icon={<Wallet className="size-4" />}
          tone="primary"
          hint={<>{fmtNumber(totals.paid)} paid via the simulated gateway</>}
        />
        <StatCard
          label="Fee waivers"
          value={fmtNumber(totals.waived)}
          icon={<Landmark className="size-4" />}
          hint="Waived at intake — treated as confirmed"
        />
        <StatCard
          label="Awaiting payment"
          value={fmtNumber(totals.created)}
          icon={<Clock3 className="size-4" />}
          tone={totals.created > 0 ? 'warning' : 'default'}
          hint={totals.created > 0 ? 'Open payment, not yet confirmed' : 'No pending fee records'}
        />
      </div>

      <div className="grid mt-6 gap-4 xl:grid-cols-[1fr_20rem]">
        <Card className="rounded-2xl overflow-hidden min-w-0">
          <div className="p-4 sm:p-5 border-b border-border/60 flex flex-col md:flex-row md:items-center gap-3">
            <div className="relative flex-1 min-w-0">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search candidate, application number or gateway reference…"
                className="pl-10 pr-9 h-10 rounded-xl"
                aria-label="Search payments"
              />
              {search && (
                <button type="button" aria-label="Clear search" onClick={() => setSearch('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground p-1">
                  <X className="size-3.5" />
                </button>
              )}
            </div>
            <Tabs
              value={filter}
              onChange={(v) => setFilter(v as FilterKey)}
              tabs={[
                { value: 'all', label: 'All', count: rows.length },
                { value: 'paid', label: 'Paid', count: totals.paid },
                { value: 'waived', label: 'Waived', count: totals.waived },
                { value: 'pending', label: 'Pending', count: totals.created },
              ]}
            />
          </div>

          {loading && rows.length === 0 ? (
            <div className="p-5 space-y-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="flex items-center gap-4">
                  <div className="flex-1 space-y-1.5">
                    <Skeleton className="h-3.5 w-44" />
                    <Skeleton className="h-3 w-28" />
                  </div>
                  <Skeleton className="h-6 w-16 rounded-full" />
                  <Skeleton className="h-8 w-24 rounded-lg" />
                </div>
              ))}
            </div>
          ) : error ? (
            <ErrorState error={error} onRetry={() => { setLoading(true); void load(); }} />
          ) : enriched.length === 0 ? (
            <EmptyState
              icon={<ReceiptText className="size-5" />}
              title={rows.length === 0 ? 'No payments recorded yet' : 'No payments match this view'}
              description={rows.length === 0 ? 'Create an application and open a checkout to see the fee ledger fill up.' : 'Try a different status filter or clear the search.'}
              action={
                rows.length > 0 ? (
                  <Button variant="outline" size="sm" onClick={() => { setFilter('all'); setSearch(''); }}>
                    Clear filters
                  </Button>
                ) : (
                  <Link to="/app/candidates">
                    <Button size="sm" className="rounded-lg">
                      Open candidates <ArrowRight className="size-3.5" />
                    </Button>
                  </Link>
                )
              }
            />
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th>Candidate</Th>
                  <Th>Application</Th>
                  <Th className="hidden lg:table-cell">Post / district</Th>
                  <Th align="right">Amount</Th>
                  <Th>Status</Th>
                  <Th className="hidden xl:table-cell">Gateway reference</Th>
                  <Th className="hidden md:table-cell">Updated</Th>
                  <Th align="right">Action</Th>
                </tr>
              </thead>
              <tbody>
                {enriched.map((r) => {
                  const pending = r.bucket === 'pending';
                  return (
                    <tr key={r.id} className="hover:bg-muted/25 transition-colors">
                      <Td>
                        <div className="font-medium text-sm">{r.name}</div>
                        <div className="text-[11px] text-muted-foreground truncate max-w-[13rem]">{r.email}</div>
                      </Td>
                      <Td>
                        <span className="font-mono text-xs">{r.application_no}</span>
                      </Td>
                      <Td className="hidden lg:table-cell">
                        <div className="text-xs">{r.post_name}</div>
                        <div className="text-[11px] text-muted-foreground">{r.district}</div>
                      </Td>
                      <Td align="right">
                        <span className="font-medium text-sm tabular">{inr(r.amount_paise)}</span>
                      </Td>
                      <Td>
                        <Badge tone={statusTone(r.status)} dot>
                          {r.status === 'created' ? 'Pending' : titleCase(r.status)}
                        </Badge>
                      </Td>
                      <Td className="hidden xl:table-cell">
                        <span className="font-mono text-[11px] text-muted-foreground">{r.gateway_payment_id ?? '—'}</span>
                      </Td>
                      <Td className="hidden md:table-cell">
                        <span className="text-[11px] text-muted-foreground tabular">{fmtDateTime(r.updated_at)}</span>
                      </Td>
                      <Td align="right">
                        {pending ? (
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              variant="outline"
                              size="sm"
                              className="rounded-lg"
                              disabled={busyId !== null}
                              loading={busyId === r.id}
                              onClick={() => void openCheckout(r)}
                              title="Open a gateway checkout for this applicant"
                            >
                              Checkout
                            </Button>
                            <Button
                              size="sm"
                              className="rounded-lg"
                              disabled={busyId !== null}
                              onClick={() => void collect(r)}
                              title="Simulate a successful gateway callback"
                            >
                              <CreditCard className="size-3.5" /> Collect
                            </Button>
                          </div>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                            {r.refund_status === 'refunded' ? (
                              <Badge tone="violet">Refunded</Badge>
                            ) : (
                              <>
                                <BadgeCheck className="size-3.5 text-emerald-600" /> Settled
                              </>
                            )}
                          </span>
                        )}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
          {enriched.length > 0 && (
            <div className="px-5 py-3 border-t border-border/60 text-[11px] text-muted-foreground flex flex-wrap items-center justify-between gap-2">
              <span>
                Showing {fmtNumber(enriched.length)} of {fmtNumber(rows.length)} fee record(s)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="size-3.5 text-primary" /> Duplicate gateway callbacks are acknowledged as no-ops
              </span>
            </div>
          )}
        </Card>

        {/* side panel */}
        <div className="space-y-4">
          <Card className="rounded-2xl">
            <CardHeader icon={<CircleDollarSign className="size-4" />} title="Collection health" description="Share of candidates with a confirmed fee." />
            <CardContent className="pt-0">
              <div className="flex items-end justify-between">
                <div className="font-semibold text-3xl tracking-tight tabular">{total ? Math.round((confirmed / total) * 100) : 0}%</div>
                <div className="text-[11px] text-muted-foreground pb-1">{fmtNumber(confirmed)} of {fmtNumber(total)}</div>
              </div>
              <Progress value={confirmed} max={Math.max(1, total)} tone="success" className="mt-3 h-2" />
              <div className="mt-4 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-muted-foreground"><span className="size-2 rounded-full bg-emerald-500" /> Paid</span>
                  <span className="font-medium tabular">{fmtNumber(totals.paid)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-muted-foreground"><span className="size-2 rounded-full bg-sky-500" /> Waived</span>
                  <span className="font-medium tabular">{fmtNumber(totals.waived)}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-muted-foreground"><span className="size-2 rounded-full bg-amber-400" /> Pending</span>
                  <span className="font-medium tabular">{fmtNumber(totals.created)}</span>
                </div>
              </div>
            </CardContent>
          </Card>

          {checkoutInfo && (
            <Card className="rounded-2xl border-primary/25 bg-accent/30 animate-fade-up">
              <CardContent className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-accent-foreground">
                    <CreditCard className="size-4" /> Open checkout
                  </div>
                  <button type="button" aria-label="Dismiss checkout" onClick={() => setCheckoutInfo(null)} className="text-muted-foreground hover:text-foreground">
                    <X className="size-3.5" />
                  </button>
                </div>
                <div className="mt-3 space-y-2 text-xs">
                  <div>
                    <div className="text-[11px] text-muted-foreground">Gateway payment id</div>
                    <div className="font-mono text-[11px] break-all mt-0.5">{checkoutInfo.gatewayPaymentId}</div>
                  </div>
                  <div>
                    <div className="text-[11px] text-muted-foreground">Callback endpoint</div>
                    <div className="font-mono text-[11px] break-all mt-0.5">{checkoutInfo.callbackUrl}</div>
                  </div>
                </div>
                <div className="text-[11px] text-muted-foreground mt-3 leading-relaxed">
                  Press <span className="font-medium text-foreground">Collect</span> on the pending row to simulate a successful gateway callback.
                </div>
              </CardContent>
            </Card>
          )}

          <Card className="rounded-2xl">
            <CardHeader icon={<Banknote className="size-4" />} title="How fee collection works" />
            <CardContent className="pt-0 space-y-3.5">
              {[
                { n: '1', title: 'Checkout opens once', body: 'Ensures a single payment row per applicant, with a ₹500 fee (₹100 for objections).' },
                { n: '2', title: 'Gateway may time out', body: 'A late or duplicate success callback is matched by event id and acknowledged as a duplicate.' },
                { n: '3', title: 'Fee confirms exactly once', body: 'Only the first valid callback moves the payment from pending to paid; amounts are verified.' },
                { n: '4', title: 'Waivers and refunds are explicit', body: 'Waived fees count as confirmed. Upheld objections refund the objection fee exactly once.' },
              ].map((s) => (
                <div key={s.n} className="flex gap-3">
                  <div className="size-6 rounded-lg bg-muted text-[11px] font-mono font-medium flex items-center justify-center shrink-0 text-muted-foreground">{s.n}</div>
                  <div>
                    <div className="text-xs font-medium">{s.title}</div>
                    <div className="text-[11px] text-muted-foreground leading-relaxed mt-0.5">{s.body}</div>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>
    </AppPage>
  );
}
