import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  BadgeCheck,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleUserRound,
  Clock3,
  CreditCard,
  Download,
  FileText,
  IdCard,
  IndianRupee,
  MapPin,
  RefreshCw,
  Search,
  Send,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { api, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { DISTRICTS, POSTS, cn, fmtDate, fmtDateTime, fmtNumber, inr, pct, statusTone, titleCase } from '../lib/format';
import { AppPage } from '../components/StaffLayout';
import {
  Avatar,
  Badge,
  Button,
  Card,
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
  Table,
  Td,
  Th,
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
  stats: {
    applications: number;
    feesConfirmed: number;
    feesPending: number;
    allocated: number;
    cardsActive: number;
    cardsInvalid: number;
  };
  allocation?: { eligible: number; unallocated: number };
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
        'flex w-full items-start gap-2.5 rounded-lg border p-3 text-left transition-colors focus-ring',
        checked ? 'border-primary/35 bg-accent/60' : 'border-border bg-card hover:bg-muted/50',
      )}
    >
      <span
        className={cn(
          'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border transition-colors',
          checked ? 'border-primary bg-primary text-primary-foreground' : 'border-slate-300 bg-card',
        )}
      >
        {checked && <Check className="size-2.5" strokeWidth={3} />}
      </span>
      <span className="min-w-0">
        <span className="block text-xs font-medium text-slate-800">{label}</span>
        {hint && <span className="mt-0.5 block text-[11px] leading-4 text-muted-foreground">{hint}</span>}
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
  const [limit] = useState(25);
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
      setOverview(await api.get<OverviewStats>('/api/overview'));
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
  const filteredTotal = data?.filteredTotal ?? 0;
  const from = data && filteredTotal > 0 ? offset + 1 : 0;
  const to = data ? Math.min(offset + records.length, filteredTotal) : 0;
  const totalPages = Math.max(1, Math.ceil(filteredTotal / limit));
  const currentPage = Math.floor(offset / limit) + 1;
  const pageNumbers = Array.from({ length: totalPages }, (_, i) => i + 1).filter(
    (p) => totalPages <= 7 || p === 1 || p === totalPages || Math.abs(p - currentPage) <= 1,
  );

  const hasFilters = search !== '' || status !== 'All statuses';
  const latestCreatedAt = useMemo(() => {
    let best = 0;
    for (const r of records) {
      const t = new Date(r.createdAt).getTime();
      if (t > best) best = t;
    }
    return best ? new Date(best) : null;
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

  function goToPage(page: number) {
    setOffset((Math.min(totalPages, Math.max(1, page)) - 1) * limit);
  }

  const stats = overview?.stats;

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <Users className="size-3.5" /> Candidate ledger
          </>
        }
        title="Candidates"
        description="Every application, fee, centre and admit card in one record. Open a row to act on it."
        actions={
          <>
            <Button variant="outline" onClick={exportCsv} disabled={!records.length}>
              <Download className="size-3.5" /> Export CSV
            </Button>
            <Button onClick={() => { setForm(emptyForm); setFormError(null); setCreateOpen(true); }}>
              <UserPlus className="size-3.5" /> New application
            </Button>
          </>
        }
      />

      <div className="mt-5 grid gap-3 sm:grid-cols-3">
        <StatCard
          label="Total candidates"
          value={fmtNumber(stats?.applications ?? data?.total ?? 0)}
          icon={<Users />}
          tone="primary"
          hint="Applications in the active cycle"
        />
        <StatCard
          label="Fees confirmed"
          value={fmtNumber(stats?.feesConfirmed ?? 0)}
          icon={<IndianRupee />}
          tone="success"
          hint={
            <>
              <span className={cn((stats?.feesPending ?? 0) > 0 ? 'font-medium text-amber-700' : 'font-medium text-slate-700')}>
                {fmtNumber(stats?.feesPending ?? 0)}
              </span>{' '}
              awaiting payment
            </>
          }
        />
        <StatCard
          label="Seats allocated"
          value={fmtNumber(stats?.allocated ?? 0)}
          icon={<MapPin />}
          tone={(overview?.allocation?.unallocated ?? 0) > 0 ? 'warning' : 'success'}
          hint={
            <>
              <span className="font-medium text-slate-700">{pct(stats?.allocated ?? 0, stats?.applications ?? 0)}</span> of candidates ·{' '}
              {fmtNumber(overview?.allocation?.unallocated ?? 0)} awaiting a seat
            </>
          }
        />
      </div>

      <Card className="mt-4 overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-border p-4 sm:flex-row sm:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search by name, application number, mobile or email…"
              className="pl-9 pr-8"
              aria-label="Search candidates"
            />
            {searchInput && (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setSearchInput('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Select
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setOffset(0);
              }}
              className="min-w-[10.5rem]"
              aria-label="Filter by status"
            >
              {STATUS_OPTIONS.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </Select>
            <Button
              variant="outline"
              size="icon"
              onClick={() => void refreshAll()}
              disabled={loading || refreshing}
              title="Refresh candidates"
              aria-label="Refresh candidates"
            >
              <RefreshCw className={cn('size-3.5', (loading || refreshing) && 'animate-spin')} />
            </Button>
          </div>
        </div>

        {loading && !data ? (
          <div className="space-y-1 p-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="flex items-center gap-6 py-2.5">
                <Skeleton className="h-3.5 w-28" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-3.5 w-44" />
                  <Skeleton className="h-3 w-36" />
                </div>
                <Skeleton className="h-6 w-20 rounded-full" />
              </div>
            ))}
          </div>
        ) : error ? (
          <ErrorState error={error} onRetry={() => void loadList()} />
        ) : records.length === 0 ? (
          <EmptyState
            icon={<CircleUserRound />}
            title={hasFilters ? 'No candidates match these filters' : 'No applications yet'}
            description={hasFilters ? 'Try a different name, application number or status.' : 'Create the first application to start a candidate record.'}
            action={
              hasFilters ? (
                <Button variant="outline" size="sm" onClick={() => { setSearchInput(''); setStatus('All statuses'); setOffset(0); }}>
                  Clear filters
                </Button>
              ) : (
                <Button size="sm" onClick={() => setCreateOpen(true)}>
                  <UserPlus className="size-3.5" /> New application
                </Button>
              )
            }
          />
        ) : (
          <div className={cn('transition-opacity', loading && 'pointer-events-none opacity-60')}>
            <Table>
              <thead>
                <tr>
                  <Th>Application ID</Th>
                  <Th>Candidate</Th>
                  <Th className="hidden lg:table-cell">Applied for</Th>
                  <Th className="hidden lg:table-cell">District</Th>
                  <Th className="hidden lg:table-cell">Submitted</Th>
                  <Th>Status</Th>
                </tr>
              </thead>
              <tbody>
                {records.map((r) => (
                  <tr key={r.id} onClick={() => setSelectedId(r.id)} className="group cursor-pointer transition-colors hover:bg-[#f8fafc]">
                    <Td className="whitespace-nowrap font-mono text-[11.5px] font-medium text-slate-600">{r.applicationNo}</Td>
                    <Td>
                      <div className="max-w-[15rem] truncate text-[13px] font-medium text-slate-900">{r.name}</div>
                      <div className="max-w-[15rem] truncate text-[11.5px] text-muted-foreground">{r.email}</div>
                    </Td>
                    <Td className="hidden whitespace-nowrap text-[12.5px] text-slate-700 lg:table-cell">{r.postName}</Td>
                    <Td className="hidden whitespace-nowrap text-[12.5px] text-slate-600 lg:table-cell">{r.district}</Td>
                    <Td className="hidden whitespace-nowrap text-xs text-muted-foreground lg:table-cell">{fmtDate(r.createdAt)}</Td>
                    <Td>
                      <StatusBadge status={r.status} />
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3">
              <div className="text-xs text-muted-foreground tabular">
                Showing <span className="font-medium text-slate-700">{fmtNumber(from)}–{fmtNumber(to)}</span> of{' '}
                <span className="font-medium text-slate-700">{fmtNumber(filteredTotal)}</span> candidates
              </div>
              <div className="flex items-center gap-1">
                <Button
                  variant="outline"
                  size="sm"
                  className="px-2"
                  disabled={offset === 0 || loading}
                  onClick={() => goToPage(currentPage - 1)}
                  aria-label="Previous page"
                >
                  <ChevronLeft className="size-3.5" />
                </Button>
                {pageNumbers.map((p, idx) => {
                  const prev = pageNumbers[idx - 1];
                  const gap = prev !== undefined && p - prev > 1;
                  return (
                    <span key={p} className="flex items-center gap-1">
                      {gap && <span className="px-1 text-xs text-muted-foreground">…</span>}
                      <button
                        type="button"
                        onClick={() => goToPage(p)}
                        className={cn(
                          'h-8 min-w-8 rounded-lg px-2 text-xs font-medium tabular transition-colors focus-ring',
                          p === currentPage ? 'bg-primary text-primary-foreground' : 'border border-border bg-card text-slate-600 hover:bg-muted',
                        )}
                        aria-current={p === currentPage ? 'page' : undefined}
                      >
                        {p}
                      </button>
                    </span>
                  );
                })}
                <Button
                  variant="outline"
                  size="sm"
                  className="px-2"
                  disabled={offset + limit >= filteredTotal || loading}
                  onClick={() => goToPage(currentPage + 1)}
                  aria-label="Next page"
                >
                  <ChevronRight className="size-3.5" />
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-[#fafbfc] px-4 py-2.5 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <Clock3 className="size-3" />
                {latestCreatedAt
                  ? `Last application received ${fmtDateTime(latestCreatedAt)}`
                  : 'No applications received yet'}
              </span>
              <span>{fmtNumber(data?.total ?? 0)} total records in the ledger</span>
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
            <Button variant="outline" onClick={() => setCreateOpen(false)} disabled={creating}>
              Cancel
            </Button>
            <Button type="submit" form="new-applicant-form" loading={creating}>
              <UserPlus className="size-3.5" /> Create application
            </Button>
          </>
        }
      >
        <form id="new-applicant-form" onSubmit={createApplicant} className="space-y-4">
          {formError && (
            <div className="rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive">{formError}</div>
          )}
          <div className="grid gap-3.5 sm:grid-cols-2">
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
            <div className="mb-1.5 text-xs font-medium text-slate-700">Centre preferences</div>
            <div className="grid gap-3 sm:grid-cols-3">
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
            <div className="mt-1.5 text-[11px] text-muted-foreground">Allocation tries preferences in order, then falls back to any district with a free seat.</div>
          </div>

          <div className="grid gap-2.5 sm:grid-cols-3">
            <Checkbox checked={form.accessibleSeat} onChange={(v) => setForm({ ...form, accessibleSeat: v })} label="Accessible seat" hint="Reserves an accessible seat where available" />
            <Checkbox checked={form.scribeRequired} onChange={(v) => setForm({ ...form, scribeRequired: v })} label="Scribe required" hint="Flags the centre for a scribe" />
            <Checkbox checked={form.feeWaived} onChange={(v) => setForm({ ...form, feeWaived: v })} label="Fee waived" hint="Treated as confirmed without payment" />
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
                  loading={profileBusy === 'pay'}
                  disabled={profileBusy !== null}
                  onClick={() =>
                    profileAction('pay', async () => {
                      const r = await api.post<{ requiresPayment?: boolean; result?: { status?: string }; message?: string }>('/api/sim/gateway/collect', { applicantId: profile.applicant.id });
                      return r.message ?? (r.result?.status === 'paid' ? 'Payment confirmed at the simulated gateway' : 'Gateway callback processed');
                    })
                  }
                >
                  <CreditCard className="size-3.5" /> Pay at simulated gateway
                </Button>
              )}
              {profile.cardVersion != null && (
                <Button
                  variant="outline"
                  onClick={() =>
                    window.open(
                      `/api/candidate/admit-card/pdf?applicationNo=${encodeURIComponent(profile.applicant.applicationNo)}&dob=${encodeURIComponent(profile.applicant.dob)}`,
                      '_blank',
                      'noopener,noreferrer',
                    )
                  }
                >
                  <Download className="size-3.5" /> Admit card PDF
                </Button>
              )}
              {canRun && profile.centreCode && (
                <Button
                  variant="outline"
                  loading={profileBusy === 'reissue'}
                  disabled={profileBusy !== null}
                  onClick={() => setConfirmAction('reissue')}
                >
                  <Send className="size-3.5" /> Reissue card
                </Button>
              )}
              <Button
                variant="ghost"
                className="ml-auto"
                loading={profileBusy === 'photo'}
                disabled={profileBusy !== null}
                onClick={() => setConfirmAction('photo')}
              >
                <RefreshCw className="size-3.5" /> Update photo
              </Button>
            </>
          ) : undefined
        }
      >
        {profileLoading && !profile ? (
          <div className="space-y-3">
            <Skeleton className="h-20 rounded-xl" />
            <Skeleton className="h-24 rounded-xl" />
            <Skeleton className="h-36 rounded-xl" />
          </div>
        ) : profileError ? (
          <ErrorState error={profileError} onRetry={() => selectedId && void loadProfile(selectedId)} />
        ) : profile ? (
          <div className="space-y-4">
            <div className="flex items-start gap-3 rounded-xl border border-border bg-[#fafbfc] p-4">
              <Avatar name={profile.applicant.name} className="size-10 text-xs" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="text-[15px] font-semibold tracking-[-0.015em] text-slate-900">{profile.applicant.name}</div>
                  <StatusBadge status={profile.status} />
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">{profile.applicant.applicationNo}</div>
                <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5"><Send className="size-3" /> {profile.applicant.email}</span>
                  <span className="inline-flex items-center gap-1.5"><CircleUserRound className="size-3" /> {profile.applicant.mobile}</span>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {[
                {
                  label: 'Fee status',
                  value: <Badge tone={statusTone(profile.paymentStatus ?? 'pending')}>{titleCase(profile.paymentStatus ?? 'not started')}</Badge>,
                },
                { label: 'Fee amount', value: <span className="tabular">{profile.paymentAmountPaise != null ? inr(profile.paymentAmountPaise) : '—'}</span> },
                { label: 'Admit card', value: <span className="tabular">{profile.cardVersion != null ? `v${profile.cardVersion}` : '—'}</span> },
                { label: 'Photo version', value: <span className="tabular">v{profile.applicant.photoVersion}</span> },
              ].map((tile) => (
                <div key={tile.label} className="rounded-lg border border-border p-3">
                  <div className="text-[11px] text-muted-foreground">{tile.label}</div>
                  <div className="mt-1 text-[13px] font-semibold text-slate-900">{tile.value}</div>
                </div>
              ))}
            </div>

            <section className="overflow-hidden rounded-xl border border-border">
              <div className="flex items-center justify-between gap-3 border-b border-border bg-[#fafbfc] px-4 py-2.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-800"><IndianRupee className="size-3.5 text-muted-foreground" /> Fee &amp; payment</div>
                {profile.waived && <Badge tone="primary">Waived</Badge>}
              </div>
              <div className="px-4 py-3 text-xs leading-5 text-muted-foreground">
                {profile.paymentStatus === 'paid' || profile.paymentStatus === 'waived' ? (
                  <div className="flex items-center gap-2 text-slate-700">
                    <BadgeCheck className="size-4 shrink-0 text-emerald-600" />
                    Fee {profile.paymentStatus === 'waived' ? 'waived at intake' : 'confirmed via gateway'} — eligible for allocation.
                  </div>
                ) : profile.paymentStatus === 'created' ? (
                  <>
                    Payment opened but not yet confirmed. Retried gateway callbacks still settle this fee at most once.
                    {profile.refundStatus && profile.refundStatus !== 'none' && (
                      <span className="ml-1">Refund status: <span className="font-medium text-slate-700">{profile.refundStatus}</span>.</span>
                    )}
                  </>
                ) : (
                  'No fee record opened yet. Finance can start a checkout for ₹500 from this record or the Payments workspace.'
                )}
              </div>
            </section>

            <section className="overflow-hidden rounded-xl border border-border">
              <div className="flex items-center gap-2 border-b border-border bg-[#fafbfc] px-4 py-2.5 text-xs font-semibold text-slate-800">
                <MapPin className="size-3.5 text-muted-foreground" /> Allocation &amp; admit card
              </div>
              {profile.centreCode ? (
                <div className="grid gap-3 p-4 sm:grid-cols-2">
                  <div className="rounded-lg border border-border bg-[#fafbfc] p-3">
                    <div className="text-[11px] text-muted-foreground">Centre</div>
                    <div className="mt-0.5 text-[13px] font-medium text-slate-900">{profile.centreName}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {profile.centreCode} · Shift {profile.shiftNo} · {profile.centreDistrict}
                    </div>
                  </div>
                  <div className="rounded-lg border border-border bg-[#fafbfc] p-3">
                    <div className="text-[11px] text-muted-foreground">Exam date</div>
                    <div className="mt-0.5 text-[13px] font-medium text-slate-900">{fmtDate(profile.examDate, { weekday: 'short' })}</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">Seat type: {titleCase(profile.seatType ?? 'general')}</div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3 sm:col-span-2">
                    <div className="flex items-center gap-3">
                      <span className={cn('flex size-8 items-center justify-center rounded-lg', profile.cardVersion != null ? 'bg-emerald-50 text-emerald-700' : 'bg-muted text-muted-foreground')}>
                        <IdCard className="size-4" />
                      </span>
                      <div>
                        <div className="text-xs font-medium text-slate-800">
                          {profile.cardVersion != null ? `Active admit card · version ${profile.cardVersion}` : 'Admit card not generated yet'}
                        </div>
                        <div className="mt-0.5 text-[11px] text-muted-foreground">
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
                <div className="px-4 py-3.5 text-xs leading-5 text-muted-foreground">
                  Not allocated yet. Run seat allocation to place this candidate; admit cards become available after payment and allocation.
                </div>
              )}
            </section>

            <section className="overflow-hidden rounded-xl border border-border">
              <div className="flex items-center gap-2 border-b border-border bg-[#fafbfc] px-4 py-2.5 text-xs font-semibold text-slate-800">
                <FileText className="size-3.5 text-muted-foreground" /> Application details
              </div>
              <dl className="grid gap-x-6 gap-y-3 p-4 text-xs sm:grid-cols-2">
                {[
                  ['Date of birth', fmtDate(profile.applicant.dob)],
                  ['Home district', profile.applicant.district],
                  ['Post applied for', profile.applicant.postName],
                  ['Application received', fmtDateTime(profile.applicant.createdAt)],
                  ['Accessible seat requested', profile.applicant.accessibleSeat ? 'Yes' : 'No'],
                  ['Scribe required', profile.applicant.scribeRequired ? 'Yes' : 'No'],
                ].map(([k, v]) => (
                  <div key={k} className="flex items-start justify-between gap-3">
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="text-right font-medium text-slate-800">{v}</dd>
                  </div>
                ))}
                <div className="pt-1 sm:col-span-2">
                  <div className="mb-2 text-muted-foreground">Centre preferences, in order</div>
                  <div className="flex flex-wrap gap-1.5">
                    {(profile.applicant.preferences ?? []).map((p, i) => (
                      <span key={`${p}-${i}`} className="inline-flex items-center gap-1.5 rounded-md border border-border bg-[#fafbfc] px-2 py-1 text-[11.5px] text-slate-700">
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

      {/* Confirmation modals */}
      <Modal
        open={confirmAction !== null}
        onClose={() => setConfirmAction(null)}
        title={confirmAction === 'photo' ? 'Update candidate photo?' : 'Reissue admit card?'}
        description={
          confirmAction === 'photo'
            ? 'This bumps the photo version. An active admit card is invalidated immediately and a fresh card is queued in the urgent lane.'
            : 'The current admit card is invalidated immediately and a new version is queued ahead of any bulk generation.'
        }
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => setConfirmAction(null)} disabled={profileBusy !== null}>
              Cancel
            </Button>
            <Button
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
              {confirmAction === 'photo' ? <RefreshCw className="size-3.5" /> : <Send className="size-3.5" />}
              {confirmAction === 'photo' ? 'Update photo & reissue' : 'Reissue card'}
            </Button>
          </>
        }
      >
        {profile && (
          <div className="rounded-lg border border-border bg-[#fafbfc] p-3.5 text-xs">
            <div className="text-[13px] font-medium text-slate-900">{profile.applicant.name}</div>
            <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">{profile.applicant.applicationNo}</div>
            {profile.cardVersion != null && (
              <div className="mt-2 text-muted-foreground">Current card: version {profile.cardVersion} · photo v{profile.cardPhotoVersion ?? '—'}</div>
            )}
          </div>
        )}
      </Modal>
    </AppPage>
  );
}

