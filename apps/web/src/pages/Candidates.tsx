import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  BadgeCheck,
  CalendarDays,
  Check,
  ChevronRight,
  CircleUserRound,
  CreditCard,
  Download,
  FileText,
  Filter,
  IdCard,
  IndianRupee,
  Loader2,
  MapPin,
  Plus,
  RefreshCw,
  Search,
  Send,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { api, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import {
  DISTRICTS,
  POSTS,
  cn,
  fmtDate,
  fmtDateTime,
  fmtNumber,
  inr,
  statusTone,
  titleCase,
} from '../lib/format';
import { AppPage } from '../components/StaffLayout';
import {
  Avatar,
  Badge,
  Button,
  Card,
  CardContent,
  Drawer,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  Skeleton,
  StatCard,
  Td,
  Th,
  Table,
  useToast,
} from '../components/ui';

interface CandidateRow {
  id: string;
  applicationNo: string;
  name: string;
  email: string;
  mobile: string;
  postName: string;
  district: string;
  dob: string;
  createdAt: string;
  accessibleSeat: boolean;
  photoVersion: number;
  paymentStatus: string | null;
  allocationId: string | null;
  centreCode: string | null;
  centreName: string | null;
  shiftNo: number | null;
  activeCardVersion: number | null;
  cardPhotoVersion: number | null;
  status: 'Action required' | 'Under review' | 'Verified';
}

interface ListResponse {
  total: number;
  filteredTotal: number;
  limit: number;
  offset: number;
  records: CandidateRow[];
}

interface OverviewStats {
  stats: { applications: number; feesConfirmed: number; feesPending: number; allocated: number; cardsActive: number; cardsInvalid: number };
}

interface Profile {
  applicant: {
    id: string;
    applicationNo: string;
    name: string;
    email: string;
    mobile: string;
    dob: string;
    district: string;
    postName: string;
    preferences: string[];
    accessibleSeat: boolean;
    scribeRequired: boolean;
    feeWaived: boolean;
    photoVersion: number;
    createdAt: string;
  };
  paymentStatus: string | null;
  paymentAmountPaise: number | null;
  waived: boolean | null;
  refundStatus: string | null;
  centreCode: string | null;
  centreName: string | null;
  centreDistrict: string | null;
  shiftNo: number | null;
  examDate: string | null;
  seatType: string | null;
  cardVersion: number | null;
  cardPhotoVersion: number | null;
  cardIssuedAt: string | null;
  status: 'Action required' | 'Under review' | 'Verified';
}

const STATUS_OPTIONS = ['All statuses', 'Verified', 'Under review', 'Action required'];

const emptyForm = {
  name: '',
  email: '',
  mobile: '',
  dob: '',
  district: 'Vijayawada',
  postName: 'Junior Assistant',
  pref1: 'Vijayawada',
  pref2: 'Guntur',
  pref3: 'Kurnool',
  accessibleSeat: false,
  scribeRequired: false,
  feeWaived: false,
};

function Checkbox({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  hint?: string;
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className={cn(
        'w-full flex items-start gap-3 rounded-xl border p-3 text-left transition-colors focus-ring',
        checked ? 'border-primary/40 bg-accent/40' : 'border-border/70 bg-card hover:bg-muted/40',
      )}
    >
      <span
        className={cn(
          'mt-0.5 size-4 rounded-md border flex items-center justify-center shrink-0 transition-colors',
          checked ? 'bg-primary border-primary text-primary-foreground' : 'border-border bg-card',
        )}
      >
        {checked && <Check className="size-3" />}
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium">{label}</span>
        {hint && <span className="block text-[11px] text-muted-foreground mt-0.5 leading-relaxed">{hint}</span>}
      </span>
    </button>
  );
}

function StatusBadge({ status }: { status: string }) {
  return (
    <Badge tone={statusTone(status)} dot>
      {status}
    </Badge>
  );
}

export default function Candidates() {
  const { user } = useAuth();
  const toast = useToast();
  const canRun = user?.role === 'admin' || user?.role === 'controller';
  const canMoney = user?.role === 'admin' || user?.role === 'finance' || user?.role === 'controller';
  const [params] = useSearchParams();
  const initialSearch = params.get('search') ?? '';

  const [searchInput, setSearchInput] = useState(initialSearch);
  const [search, setSearch] = useState(initialSearch);
  const [status, setStatus] = useState('All statuses');
  const [limit, setLimit] = useState(25);
  const [offset, setOffset] = useState(0);

  const [data, setData] = useState<ListResponse | null>(null);
  const [overview, setOverview] = useState<OverviewStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileError, setProfileError] = useState<unknown>(null);
  const [profileBusy, setProfileBusy] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<'photo' | 'reissue' | null>(null);
  const firstLoad = useRef(true);

  useEffect(() => {
    const t = window.setTimeout(() => {
      setSearch(searchInput.trim());
      setOffset(0);
    }, 350);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const loadList = useCallback(
    async (quiet = false) => {
      if (!quiet) setLoading(true);
      setError(null);
      try {
        const res = await api.get<ListResponse>(`/api/candidates${qs({ search, status, limit, offset })}`);
        setData(res);
      } catch (e) {
        setError(e);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [search, status, limit, offset],
  );

  const loadOverview = useCallback(async () => {
    try {
      const res = await api.get<OverviewStats>('/api/overview');
      setOverview(res);
    } catch {
      /* optional contextual stats */
    }
  }, []);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const loadProfile = useCallback(async (id: string, quiet = false) => {
    if (!quiet) setProfileLoading(true);
    setProfileError(null);
    try {
      setProfile(await api.get<Profile>(`/api/candidates/${id}`));
    } catch (e) {
      setProfileError(e);
    } finally {
      setProfileLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedId) {
      setProfile(null);
      void loadProfile(selectedId);
    }
  }, [selectedId, loadProfile]);

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    await Promise.all([loadList(true), loadOverview()]);
    if (selectedId) await loadProfile(selectedId, true);
  }, [loadList, loadOverview, loadProfile, selectedId]);

  const records = data?.records ?? [];
  const from = data && data.filteredTotal > 0 ? offset + 1 : 0;
  const to = data ? Math.min(offset + records.length, data.filteredTotal) : 0;

  const statusCounts = useMemo(() => {
    const c: Record<string, number> = { Verified: 0, 'Under review': 0, 'Action required': 0 };
    for (const r of records) c[r.status] = (c[r.status] ?? 0) + 1;
    return c;
  }, [records]);

  async function createApplicant(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!form.name.trim() || form.name.trim().length < 2) return setFormError('Enter the candidate’s full name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return setFormError('Enter a valid email address.');
    if (!/^\d{10,15}$/.test(form.mobile.trim())) return setFormError('Mobile number must be 10–15 digits.');
    if (!form.dob) return setFormError('Date of birth is required (YYYY-MM-DD).');
    setCreating(true);
    try {
      const created = await api.post<{ id: string; applicationNo: string }>('/api/candidates', {
        name: form.name.trim(),
        email: form.email.trim(),
        mobile: form.mobile.trim(),
        dob: form.dob,
        district: form.district,
        postName: form.postName,
        preferences: [form.pref1, form.pref2, form.pref3],
        accessibleSeat: form.accessibleSeat,
        scribeRequired: form.scribeRequired,
        feeWaived: form.feeWaived,
      });
      toast.success('Application created', `${created.applicationNo} · ${form.name.trim()}`);
      setCreateOpen(false);
      setForm(emptyForm);
      setOffset(0);
      setSearchInput('');
      setSearch('');
      await refreshAll();
      setSelectedId(created.id);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Could not create the application');
    } finally {
      setCreating(false);
    }
  }

  async function profileAction(key: string, fn: () => Promise<string | void>) {
    if (!selectedId) return;
    setProfileBusy(key);
    try {
      const msg = await fn();
      if (msg) toast.success(msg);
      await refreshAll();
    } catch (e) {
      toast.error('Action failed', e instanceof Error ? e.message : String(e));
    } finally {
      setProfileBusy(null);
      setConfirmAction(null);
    }
  }

  function exportCsv() {
    if (!records.length) return;
    const header = ['applicationNo', 'name', 'email', 'mobile', 'postName', 'district', 'dob', 'feeStatus', 'centreCode', 'centreName', 'shiftNo', 'cardVersion', 'status'];
    const lines = [header.join(',')];
    for (const r of records) {
      lines.push(
        [
          r.applicationNo,
          r.name,
          r.email,
          r.mobile,
          r.postName,
          r.district,
          r.dob,
          r.paymentStatus ?? 'not_started',
          r.centreCode ?? '',
          r.centreName ?? '',
          r.shiftNo ?? '',
          r.activeCardVersion ?? '',
          r.status,
        ]
          .map((v) => `"${String(v).replace(/"/g, '""')}"`)
          .join(','),
      );
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `parikshahub-candidates-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${records.length} candidate row(s)`);
  }

  const hasFilters = search !== '' || status !== 'All statuses';

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <Users className="size-4" /> Candidate ledger
          </>
        }
        title="Candidates"
        description="Every application, fee, centre and admit card in one record. Open a row to act on it."
        actions={
          <>
            <Button variant="outline" className="rounded-xl" onClick={exportCsv} disabled={!records.length}>
              <Download className="size-4" /> Export CSV
            </Button>
            <Button className="rounded-xl" onClick={() => { setForm(emptyForm); setFormError(null); setCreateOpen(true); }}>
              <UserPlus className="size-4" /> New application
            </Button>
          </>
        }
      />

      <div className="grid mt-6 gap-4 grid-cols-2 xl:grid-cols-4">
        <StatCard label="Total applications" value={fmtNumber(overview?.stats.applications ?? data?.total ?? 0)} icon={<Users className="size-4" />} hint="All cycles in this workspace" />
        <StatCard label="Fees confirmed" value={fmtNumber(overview?.stats.feesConfirmed ?? 0)} icon={<IndianRupee className="size-4" />} tone="success" hint={<><span className="font-medium text-amber-700">{fmtNumber(overview?.stats.feesPending ?? 0)}</span> payment(s) pending</>} />
        <StatCard label="Seats allocated" value={fmtNumber(overview?.stats.allocated ?? 0)} icon={<MapPin className="size-4" />} tone="primary" hint={`${fmtNumber(overview?.stats.cardsActive ?? 0)} active admit card(s)`} />
        <StatCard label="On this page" value={fmtNumber(records.length)} icon={<BadgeCheck className="size-4" />} hint={<>{statusCounts['Verified']} verified · {statusCounts['Under review']} in review</>} />
      </div>

      <Card className="mt-6 rounded-2xl overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-border/60 flex flex-col lg:flex-row lg:items-center gap-3">
          <div className="relative flex-1 min-w-0">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
            <Input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search by name, application number, mobile or email…"
              className="pl-10 pr-9 h-11 rounded-xl"
              aria-label="Search candidates"
            />
            {searchInput && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchInput('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative">
              <Filter className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground z-10" />
              <Select
                value={status}
                onChange={(e) => {
                  setStatus(e.target.value);
                  setOffset(0);
                }}
                className="pl-9 h-11 rounded-xl min-w-[10.5rem]"
                aria-label="Filter by status"
              >
                {STATUS_OPTIONS.map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </Select>
            </div>
            <Button variant="outline" size="md" className="rounded-xl h-11" onClick={() => void refreshAll()} disabled={loading || refreshing}>
              <RefreshCw className={cn('size-4', (loading || refreshing) && 'animate-spin')} /> Refresh
            </Button>
          </div>
        </div>

        {hasFilters && (
          <div className="px-5 py-2.5 bg-muted/30 border-b border-border/50 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>Active filters:</span>
            {search && (
              <button type="button" onClick={() => setSearchInput('')} className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 text-foreground hover:bg-muted">
                “{search}” <X className="size-3" />
              </button>
            )}
            {status !== 'All statuses' && (
              <button type="button" onClick={() => { setStatus('All statuses'); setOffset(0); }} className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 text-foreground hover:bg-muted">
                {status} <X className="size-3" />
              </button>
            )}
            <button type="button" onClick={() => { setSearchInput(''); setStatus('All statuses'); }} className="text-primary font-medium hover:underline underline-offset-4 ml-1">
              Clear all
            </button>
            <span className="ml-auto tabular">{fmtNumber(data?.filteredTotal ?? 0)} matching record(s)</span>
          </div>
        )}

        {loading && !data ? (
          <div className="p-5 space-y-3">
            {Array.from({ length: 7 }).map((_, i) => (
              <div key={i} className="flex items-center gap-4">
                <Skeleton className="size-9 rounded-full" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-3.5 w-48" />
                  <Skeleton className="h-3 w-32" />
                </div>
                <Skeleton className="h-6 w-24 rounded-full" />
              </div>
            ))}
          </div>
        ) : error ? (
          <ErrorState error={error} onRetry={() => void loadList()} />
        ) : records.length === 0 ? (
          <EmptyState
            icon={<CircleUserRound className="size-5" />}
            title={hasFilters ? 'No candidates match these filters' : 'No applications yet'}
            description={hasFilters ? 'Try a different name, application number or status.' : 'Create the first application to start a candidate record.'}
            action={
              hasFilters ? (
                <Button variant="outline" size="sm" onClick={() => { setSearchInput(''); setStatus('All statuses'); setOffset(0); }}>
                  Clear filters
                </Button>
              ) : (
                <Button size="sm" onClick={() => setCreateOpen(true)}>
                  <Plus className="size-3.5" /> New application
                </Button>
              )
            }
          />
        ) : (
          <div className={cn('transition-opacity', loading && 'opacity-60 pointer-events-none')}>
            <Table>
              <thead>
                <tr>
                  <Th>Candidate</Th>
                  <Th>Application</Th>
                  <Th className="hidden md:table-cell">Post & district</Th>
                  <Th>Fee</Th>
                  <Th className="hidden lg:table-cell">Centre / shift</Th>
                  <Th className="hidden sm:table-cell">Admit card</Th>
                  <Th>Status</Th>
                  <Th className="w-10" />
                </tr>
              </thead>
              <tbody>
                {records.map((r) => (
                  <tr
                    key={r.id}
                    onClick={() => setSelectedId(r.id)}
                    className="cursor-pointer hover:bg-muted/30 transition-colors group"
                  >
                    <Td>
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar name={r.name} className="size-8 text-[11px]" />
                        <div className="min-w-0">
                          <div className="font-medium text-sm truncate max-w-[12rem]">{r.name}</div>
                          <div className="text-[11px] text-muted-foreground truncate max-w-[14rem]">{r.email}</div>
                        </div>
                      </div>
                    </Td>
                    <Td>
                      <div className="font-mono text-xs">{r.applicationNo}</div>
                      <div className="text-[11px] text-muted-foreground md:hidden">{r.postName}</div>
                    </Td>
                    <Td className="hidden md:table-cell">
                      <div className="text-xs font-medium">{r.postName}</div>
                      <div className="text-[11px] text-muted-foreground">{r.district}</div>
                    </Td>
                    <Td>
                      <Badge tone={statusTone(r.paymentStatus ?? 'pending')}>{titleCase(r.paymentStatus ?? 'not started')}</Badge>
                    </Td>
                    <Td className="hidden lg:table-cell">
                      {r.centreCode ? (
                        <>
                          <div className="text-xs font-medium">
                            {r.centreCode} <span className="text-muted-foreground font-normal">· Shift {r.shiftNo}</span>
                          </div>
                          <div className="text-[11px] text-muted-foreground truncate max-w-[11rem]">{r.centreName}</div>
                        </>
                      ) : (
                        <span className="text-xs text-muted-foreground">Not allocated</span>
                      )}
                    </Td>
                    <Td className="hidden sm:table-cell">
                      {r.activeCardVersion != null ? (
                        <Badge tone="success">
                          <IdCard className="size-3" /> v{r.activeCardVersion}
                        </Badge>
                      ) : (
                        <span className="text-xs text-muted-foreground">—</span>
                      )}
                    </Td>
                    <Td>
                      <StatusBadge status={r.status} />
                    </Td>
                    <Td align="right">
                      <ChevronRight className="size-4 text-muted-foreground/60 group-hover:text-primary transition-colors inline" />
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-t border-border/60 text-xs text-muted-foreground">
              <div className="flex items-center gap-3">
                <span className="tabular">
                  Showing <span className="text-foreground font-medium">{fmtNumber(from)}</span>–<span className="text-foreground font-medium">{fmtNumber(to)}</span> of{' '}
                  <span className="text-foreground font-medium">{fmtNumber(data?.filteredTotal ?? 0)}</span>
                </span>
                <span className="hidden sm:inline text-border">|</span>
                <label className="hidden sm:flex items-center gap-1.5">
                  Rows
                  <select
                    value={limit}
                    onChange={(e) => { setLimit(Number(e.target.value)); setOffset(0); }}
                    className="rounded-lg border border-input bg-card px-2 py-1 text-xs focus-ring"
                  >
                    {[10, 25, 50, 100].map((n) => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" className="rounded-lg" disabled={offset === 0 || loading} onClick={() => setOffset(Math.max(0, offset - limit))}>
                  <ArrowLeft className="size-3.5" /> Previous
                </Button>
                <Button variant="outline" size="sm" className="rounded-lg" disabled={offset + limit >= (data?.filteredTotal ?? 0) || loading} onClick={() => setOffset(offset + limit)}>
                  Next <ArrowRight className="size-3.5" />
                </Button>
              </div>
            </div>
          </div>
        )}
      </Card>

      {/* New application modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="New application"
        description="Create a candidate record. Fee collection and seat allocation happen after intake."
        size="lg"
        footer={
          <>
            <Button variant="outline" className="rounded-xl" onClick={() => setCreateOpen(false)} disabled={creating}>
              Cancel
            </Button>
            <Button className="rounded-xl" type="submit" form="new-applicant-form" loading={creating}>
              <UserPlus className="size-4" /> Create application
            </Button>
          </>
        }
      >
        <form id="new-applicant-form" onSubmit={createApplicant} className="space-y-5">
          {formError && (
            <div className="rounded-xl border border-destructive/20 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive">{formError}</div>
          )}
          <div className="grid sm:grid-cols-2 gap-4">
            <Field label="Full name" className="sm:col-span-2">
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Kavya Reddy" autoFocus />
            </Field>
            <Field label="Email">
              <Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="kavya.reddy@example.test" />
            </Field>
            <Field label="Mobile" hint="10–15 digits">
              <Input inputMode="numeric" value={form.mobile} onChange={(e) => setForm({ ...form, mobile: e.target.value.replace(/\D/g, '').slice(0, 15) })} placeholder="9876543210" />
            </Field>
            <Field label="Date of birth" hint="Used for candidate sign-in">
              <Input type="date" value={form.dob} onChange={(e) => setForm({ ...form, dob: e.target.value })} />
            </Field>
            <Field label="Post applied for">
              <Select value={form.postName} onChange={(e) => setForm({ ...form, postName: e.target.value })}>
                {POSTS.map((p) => (
                  <option key={p}>{p}</option>
                ))}
              </Select>
            </Field>
            <Field label="Home district">
              <Select value={form.district} onChange={(e) => setForm({ ...form, district: e.target.value as typeof form.district, pref1: e.target.value })}>
                {DISTRICTS.map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </Select>
            </Field>
          </div>

          <div>
            <div className="text-xs font-medium text-foreground/80 mb-1.5">Centre preferences</div>
            <div className="grid sm:grid-cols-3 gap-3">
              {(['pref1', 'pref2', 'pref3'] as const).map((key, i) => (
                <Field key={key} label={`Preference ${i + 1}`}>
                  <Select value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })}>
                    {DISTRICTS.map((d) => (
                      <option key={d}>{d}</option>
                    ))}
                  </Select>
                </Field>
              ))}
            </div>
            <div className="text-[11px] text-muted-foreground mt-1.5">Allocation tries preferences in order, then falls back to any district with a free seat.</div>
          </div>

          <div className="grid sm:grid-cols-3 gap-3">
            <Checkbox checked={form.accessibleSeat} onChange={(v) => setForm({ ...form, accessibleSeat: v })} label="Accessible seat" hint="Reserves an accessible seat where available" />
            <Checkbox checked={form.scribeRequired} onChange={(v) => setForm({ ...form, scribeRequired: v })} label="Scribe required" hint="Flags the centre for a scribe" />
            <Checkbox checked={form.feeWaived} onChange={(v) => setForm({ ...form, feeWaived: v })} label="Fee waived" hint="Fee is treated as confirmed without payment" />
          </div>
        </form>
      </Modal>

      {/* Profile drawer */}
      <Drawer
        open={selectedId !== null}
        onClose={() => { setSelectedId(null); setConfirmAction(null); }}
        title={profileLoading && !profile ? 'Loading candidate…' : profile?.applicant.name ?? 'Candidate record'}
        description={profile ? `${profile.applicant.applicationNo} · ${profile.applicant.postName}` : undefined}
        width="max-w-2xl"
        footer={
          profile ? (
            <>
              {profile.status !== 'Verified' && profile.paymentStatus !== 'paid' && profile.paymentStatus !== 'waived' && canMoney && (
                <Button
                  className="rounded-xl"
                  loading={profileBusy === 'pay'}
                  disabled={profileBusy !== null}
                  onClick={() =>
                    profileAction('pay', async () => {
                      const r = await api.post<{ requiresPayment?: boolean; result?: { status?: string }; message?: string }>('/api/sim/gateway/collect', { applicantId: profile.applicant.id });
                      return r.message ?? (r.result?.status === 'paid' ? 'Payment confirmed at the simulated gateway' : 'Gateway callback processed');
                    })
                  }
                >
                  <CreditCard className="size-4" /> Pay at simulated gateway
                </Button>
              )}
              {profile.cardVersion != null && (
                <Button
                  variant="outline"
                  className="rounded-xl"
                  onClick={() =>
                    window.open(
                      `/api/candidate/admit-card/pdf?applicationNo=${encodeURIComponent(profile.applicant.applicationNo)}&dob=${encodeURIComponent(profile.applicant.dob)}`,
                      '_blank',
                      'noopener,noreferrer',
                    )
                  }
                >
                  <Download className="size-4" /> Download admit card PDF
                </Button>
              )}
              {canRun && profile.centreCode && (
                <Button
                  variant="outline"
                  className="rounded-xl"
                  loading={profileBusy === 'reissue'}
                  disabled={profileBusy !== null}
                  onClick={() => setConfirmAction('reissue')}
                >
                  <Send className="size-4" /> Reissue admit card
                </Button>
              )}
              <Button
                variant="ghost"
                className="rounded-xl ml-auto"
                loading={profileBusy === 'photo'}
                disabled={profileBusy !== null}
                onClick={() => setConfirmAction('photo')}
              >
                <RefreshCw className="size-4" /> Update photo
              </Button>
            </>
          ) : undefined
        }
      >
        {profileLoading && !profile ? (
          <div className="space-y-4">
            <Skeleton className="h-24 rounded-2xl" />
            <Skeleton className="h-40 rounded-2xl" />
            <Skeleton className="h-32 rounded-2xl" />
          </div>
        ) : profileError ? (
          <ErrorState error={profileError} onRetry={() => selectedId && void loadProfile(selectedId)} />
        ) : profile ? (
          <div className="space-y-5">
            {/* identity */}
            <div className="rounded-2xl border border-border/70 bg-muted/30 p-4 flex items-start gap-4">
              <Avatar name={profile.applicant.name} className="size-12 text-sm" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="font-semibold text-lg tracking-tight">{profile.applicant.name}</div>
                  <StatusBadge status={profile.status} />
                </div>
                <div className="font-mono text-xs text-muted-foreground mt-1">{profile.applicant.applicationNo}</div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground mt-2">
                  <span className="inline-flex items-center gap-1.5"><Send className="size-3" /> {profile.applicant.email}</span>
                  <span className="inline-flex items-center gap-1.5"><CircleUserRound className="size-3" /> {profile.applicant.mobile}</span>
                </div>
              </div>
            </div>

            {Boolean(profileError) && <div className="rounded-xl border border-destructive/20 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive">{String((profileError as Error)?.message ?? profileError)}</div>}

            {/* quick tiles */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="rounded-xl border border-border/70 bg-card p-3.5">
                <div className="text-[11px] text-muted-foreground">Fee status</div>
                <div className="mt-1.5"><Badge tone={statusTone(profile.paymentStatus ?? 'pending')}>{titleCase(profile.paymentStatus ?? 'not started')}</Badge></div>
              </div>
              <div className="rounded-xl border border-border/70 bg-card p-3.5">
                <div className="text-[11px] text-muted-foreground">Fee amount</div>
                <div className="font-semibold text-lg tabular mt-0.5">{profile.paymentAmountPaise != null ? inr(profile.paymentAmountPaise) : '—'}</div>
              </div>
              <div className="rounded-xl border border-border/70 bg-card p-3.5">
                <div className="text-[11px] text-muted-foreground">Admit card</div>
                <div className="font-semibold text-lg tabular mt-0.5">{profile.cardVersion != null ? `v${profile.cardVersion}` : '—'}</div>
              </div>
              <div className="rounded-xl border border-border/70 bg-card p-3.5">
                <div className="text-[11px] text-muted-foreground">Photo version</div>
                <div className="font-semibold text-lg tabular mt-0.5">v{profile.applicant.photoVersion}</div>
              </div>
            </div>

            {/* payment */}
            <section className="rounded-2xl border border-border/70 bg-card overflow-hidden">
              <div className="px-4 py-3 border-b border-border/60 flex items-center justify-between gap-3">
                <div className="font-semibold text-sm flex items-center gap-2"><IndianRupee className="size-4 text-muted-foreground" /> Fee & payment</div>
                {profile.waived && <Badge tone="primary">Waived</Badge>}
              </div>
              <div className="px-4 py-3.5 text-xs text-muted-foreground leading-relaxed">
                {profile.paymentStatus === 'paid' || profile.paymentStatus === 'waived' ? (
                  <div className="flex items-center gap-2 text-foreground">
                    <BadgeCheck className="size-4 text-emerald-600" />
                    Fee {profile.paymentStatus === 'waived' ? 'waived at intake' : 'confirmed via gateway'} — the candidate is eligible for allocation.
                  </div>
                ) : profile.paymentStatus === 'created' ? (
                  <>
                    A payment is open but not yet confirmed. The gateway may retry success callbacks; ParikshaHub pays the fee at most once.
                    {profile.refundStatus && <span className="ml-1">Refund status: <span className="font-medium text-foreground">{profile.refundStatus}</span>.</span>}
                  </>
                ) : (
                  'No fee record has been opened yet. The candidate or finance desk can start a checkout for ₹500.'
                )}
              </div>
            </section>

            {/* allocation & card */}
            <section className="rounded-2xl border border-border/70 bg-card overflow-hidden">
              <div className="px-4 py-3 border-b border-border/60 font-semibold text-sm flex items-center gap-2">
                <MapPin className="size-4 text-muted-foreground" /> Allocation & admit card
              </div>
              {profile.centreCode ? (
                <div className="p-4 grid sm:grid-cols-2 gap-4">
                  <div className="rounded-xl bg-muted/40 border border-border/60 p-3.5">
                    <div className="text-[11px] text-muted-foreground">Centre</div>
                    <div className="font-medium text-sm mt-1">{profile.centreName}</div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      {profile.centreCode} · Shift {profile.shiftNo} · {profile.centreDistrict}
                    </div>
                  </div>
                  <div className="rounded-xl bg-muted/40 border border-border/60 p-3.5">
                    <div className="text-[11px] text-muted-foreground">Exam date</div>
                    <div className="font-medium text-sm mt-1">{fmtDate(profile.examDate, { weekday: 'short' })}</div>
                    <div className="text-xs text-muted-foreground mt-0.5">Seat type: {titleCase(profile.seatType ?? 'general')}</div>
                  </div>
                  <div className="sm:col-span-2 rounded-xl border border-border/60 p-3.5 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <div className={cn('size-9 rounded-xl flex items-center justify-center', profile.cardVersion != null ? 'bg-emerald-50 text-emerald-700' : 'bg-muted text-muted-foreground')}>
                        <IdCard className="size-4" />
                      </div>
                      <div>
                        <div className="text-sm font-medium">
                          {profile.cardVersion != null ? `Active admit card · version ${profile.cardVersion}` : 'Admit card not generated yet'}
                        </div>
                        <div className="text-[11px] text-muted-foreground mt-0.5">
                          {profile.cardVersion != null
                            ? `Issued ${fmtDateTime(profile.cardIssuedAt)} · photo v${profile.cardPhotoVersion ?? '—'} vs current v${profile.applicant.photoVersion}`
                            : 'Generate admit cards from the Admit cards workspace, or reissue after allocation.'}
                        </div>
                      </div>
                    </div>
                    {profile.cardVersion != null && profile.cardPhotoVersion != null && profile.cardPhotoVersion < profile.applicant.photoVersion && (
                      <Badge tone="warning">Photo changed — reissue needed</Badge>
                    )}
                  </div>
                </div>
              ) : (
                <div className="px-4 py-4 text-xs text-muted-foreground">
                  Not allocated yet. Run seat allocation to place this candidate; admit cards become available after payment and allocation.
                </div>
              )}
            </section>

            {/* application details */}
            <section className="rounded-2xl border border-border/70 bg-card overflow-hidden">
              <div className="px-4 py-3 border-b border-border/60 font-semibold text-sm flex items-center gap-2">
                <FileText className="size-4 text-muted-foreground" /> Application details
              </div>
              <dl className="p-4 grid sm:grid-cols-2 gap-x-6 gap-y-3.5 text-sm">
                {[
                  ['Date of birth', fmtDate(profile.applicant.dob)],
                  ['Home district', profile.applicant.district],
                  ['Post applied for', profile.applicant.postName],
                  ['Application received', fmtDateTime(profile.applicant.createdAt)],
                  ['Accessible seat requested', profile.applicant.accessibleSeat ? 'Yes' : 'No'],
                  ['Scribe required', profile.applicant.scribeRequired ? 'Yes' : 'No'],
                ].map(([k, v]) => (
                  <div key={k} className="flex items-start justify-between gap-3">
                    <dt className="text-xs text-muted-foreground">{k}</dt>
                    <dd className="text-xs font-medium text-right">{v}</dd>
                  </div>
                ))}
                <div className="sm:col-span-2 pt-1">
                  <div className="text-xs text-muted-foreground mb-2">Centre preferences, in order</div>
                  <div className="flex flex-wrap gap-2">
                    {(profile.applicant.preferences ?? []).map((p, i) => (
                      <span key={`${p}-${i}`} className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-background px-2.5 py-1 text-xs">
                        <span className="font-mono text-[10px] text-muted-foreground">{i + 1}</span> {p}
                      </span>
                    ))}
                  </div>
                </div>
              </dl>
            </section>
          </div>
        ) : null}
      </Drawer>

      {/* confirmation modals */}
      <Modal
        open={confirmAction !== null}
        onClose={() => setConfirmAction(null)}
        title={confirmAction === 'photo' ? 'Update candidate photo?' : 'Reissue admit card?'}
        description={
          confirmAction === 'photo'
            ? 'This bumps the photo version. If the candidate has an active admit card, that card is invalidated immediately and a fresh card is queued in the urgent lane.'
            : 'The current admit card is invalidated immediately and a new version is queued ahead of any bulk generation.'
        }
        size="sm"
        footer={
          <>
            <Button variant="outline" className="rounded-xl" onClick={() => setConfirmAction(null)} disabled={profileBusy !== null}>
              Cancel
            </Button>
            <Button
              className="rounded-xl"
              loading={profileBusy === (confirmAction === 'photo' ? 'photo' : 'reissue')}
              disabled={profileBusy !== null}
              onClick={() => {
                if (!selectedId || !profile) return;
                if (confirmAction === 'photo') {
                  void profileAction('photo', async () => {
                    const r = await api.post(`/api/candidates/${selectedId}/photo`);
                    return `Photo updated to v${r.photoVersion ?? 'next'} — card reissue queued if needed`;
                  });
                } else {
                  void profileAction('reissue', async () => {
                    await api.post('/api/admit-cards/reissue', { applicantId: selectedId, reason: 'manual_reissue_from_profile' });
                    return 'Admit card reissue queued in the urgent lane';
                  });
                }
              }}
            >
              {confirmAction === 'photo' ? <RefreshCw className="size-4" /> : <Send className="size-4" />}
              {confirmAction === 'photo' ? 'Update photo & reissue' : 'Reissue card'}
            </Button>
          </>
        }
      >
        {profile && (
          <div className="rounded-xl border border-border/70 bg-muted/30 p-3.5 text-sm">
            <div className="font-medium">{profile.applicant.name}</div>
            <div className="text-xs text-muted-foreground mt-0.5 font-mono">{profile.applicant.applicationNo}</div>
            {profile.cardVersion != null && (
              <div className="text-xs text-muted-foreground mt-2">Current card: version {profile.cardVersion} · photo v{profile.cardPhotoVersion ?? '—'}</div>
            )}
          </div>
        )}
      </Modal>
    </AppPage>
  );
}
