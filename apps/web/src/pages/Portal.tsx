import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bell,
  CheckCircle2,
  Clock3,
  Download,
  FileText,
  History,
  IdCard,
  LockKeyhole,
  Mail,
  MapPin,
  MessageCircle,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  Trophy,
  UserRound,
} from 'lucide-react';
import { api, apiFetch, qs } from '../lib/api';
import { useAuth } from '../lib/auth';
import { cn, fmtDate, fmtDateTime, fmtNumber, inr, statusTone, titleCase } from '../lib/format';
import {
  Badge,
  BrandMark,
  Button,
  Card,
  CardContent,
  CardHeader,
  EmptyState,
  ErrorState,
  Field,
  Input,
  Skeleton,
  Table,
  Tabs,
  Td,
  Th,
  useToast,
} from '../components/ui';

/* ----------------------------- API types ----------------------------- */

interface AdmitCardStatus {
  demoData: boolean;
  applicant: { id: string; applicationNo: string; name: string; photoVersion: number };
  feeStatus: string;
  allocation: null | {
    centreCode: string;
    centreName: string;
    shiftNo: number;
    examDate: string;
    seatType: string;
  };
  card: null | { id: string; version: number; issuedAt: string; photoVersion: number };
  lastInvalidated: null | { version: number; reason: string | null; invalidatedAt: string | null };
  generation: null | { status: string; kind: string; batchId: string; batchStatus: string };
}

interface ResultResponse {
  status: 'published' | 'no_result' | 'not_published' | 'not_evaluated' | 'invalid_credentials';
  revisionNo?: number;
  publishedAt?: string;
  revisionReason?: string;
  candidate?: { applicationNo: string; name: string };
  result?: {
    rank: number;
    totalCandidates: number;
    shiftNo: number;
    rawMarks: number;
    normalisedMarks: number;
    wrongCount: number;
    markChanges: { keyVersion?: number; delta?: number; reason?: string; [k: string]: unknown }[] | null;
  };
  trace?: {
    sheetId: string;
    keyVersion: null | { id: string; version: number; status: string };
    normalisationVersion: null | { id: string; version: number };
  };
  previousRevisions?: Array<{
    revisionNo: number;
    publishedAt: string | null;
    rank: number;
    rawMarks: number;
    normalisedMarks: number;
    markChanges: unknown;
  }>;
}

interface HistoryResponse {
  applicant: { applicationNo: string; name: string };
  status: string;
  revisions: Array<{
    revisionNo: number;
    publishedAt: string | null;
    rank: number;
    rawMarks: number;
    normalisedMarks: number;
    markChanges: unknown;
  }>;
  scoreHistory: Array<{
    sheetId: string;
    shiftNo: number;
    keyVersionId: string;
    keyVersion: number | null;
    normalisationVersionId: string | null;
    normalisationVersion: number | null;
    rawMarks: number;
    normalisedMarks: number | null;
    reason: string | null;
    createdAt: string;
  }>;
  explanation: string;
}

interface NotificationRow {
  id: string;
  channel: string;
  template: string;
  eventKey: string;
  status: string;
  createdAt: string;
  sentAt: string | null;
  deliveredAt: string | null;
}

type TabKey = 'admit-card' | 'result' | 'notifications';

const TABS: Array<{ value: TabKey; label: string }> = [
  { value: 'admit-card', label: 'Admit card' },
  { value: 'result', label: 'Result' },
  { value: 'notifications', label: 'Notifications' },
];

const DEMO_HINT = { applicationNo: 'AP-26-100001', dob: '1994-01-01' };

function ChannelIcon({ channel }: { channel: string }) {
  const c = channel.toLowerCase();
  if (c.includes('sms')) return <Smartphone className="size-4" />;
  if (c.includes('whatsapp')) return <MessageCircle className="size-4" />;
  return <Mail className="size-4" />;
}

function ChannelLabel({ channel }: { channel: string }) {
  const c = channel.toLowerCase();
  if (c.includes('sms')) return <>SMS</>;
  if (c.includes('whatsapp')) return <>WhatsApp</>;
  return <>Email</>;
}

export default function Portal() {
  const toast = useToast();
  const { user, logout } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialTab = (searchParams.get('tab') as TabKey | null) ?? 'admit-card';
  const [tab, setTab] = useState<TabKey>(TABS.some((t) => t.value === initialTab) ? initialTab : 'admit-card');

  const [applicationNo, setApplicationNo] = useState(searchParams.get('applicationNo') ?? '');
  const [dob, setDob] = useState(searchParams.get('dob') ?? '');
  const [submitted, setSubmitted] = useState<{ applicationNo: string; dob: string } | null>(
    searchParams.get('applicationNo') && searchParams.get('dob')
      ? { applicationNo: searchParams.get('applicationNo')!, dob: searchParams.get('dob')! }
      : null,
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [lookingUp, setLookingUp] = useState(false);

  const [card, setCard] = useState<AdmitCardStatus | null>(null);
  const [cardError, setCardError] = useState<unknown>(null);
  const [cardLoading, setCardLoading] = useState(false);
  const [result, setResult] = useState<ResultResponse | null>(null);
  const [history, setHistory] = useState<HistoryResponse | null>(null);
  const [resultError, setResultError] = useState<unknown>(null);
  const [resultLoading, setResultLoading] = useState(false);
  const [notifications, setNotifications] = useState<NotificationRow[] | null>(null);
  const [notifError, setNotifError] = useState<unknown>(null);
  const [notifLoading, setNotifLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [polling, setPolling] = useState(false);
  const pollCount = useRef(0);

  useEffect(() => {
    const t = searchParams.get('tab') as TabKey | null;
    if (t && TABS.some((x) => x.value === t) && t !== tab) setTab(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  function changeTab(next: string) {
    const t = next as TabKey;
    setTab(t);
    setSearchParams((prev) => {
      const p = new URLSearchParams(prev);
      if (t === 'admit-card') p.delete('tab');
      else p.set('tab', t);
      return p;
    }, { replace: true });
  }

  const loadCard = useCallback(async (quiet = false) => {
    if (!submitted) return;
    if (!quiet) setCardLoading(true);
    setCardError(null);
    try {
      const res = await api.get<AdmitCardStatus>(
        `/api/candidate/admit-card${qs({ applicationNo: submitted.applicationNo, dob: submitted.dob })}`,
        { token: null },
      );
      setCard(res);
    } catch (e) {
      setCardError(e);
    } finally {
      setCardLoading(false);
    }
  }, [submitted]);

  const loadResult = useCallback(async () => {
    if (!submitted) return;
    setResultLoading(true);
    setResultError(null);
    try {
      const q = qs({ applicationNo: submitted.applicationNo, dob: submitted.dob });
      const [r, h] = await Promise.all([
        api.get<ResultResponse>(`/api/candidate/result${q}`, { token: null }),
        api.get<HistoryResponse>(`/api/candidate/result/history${q}`, { token: null }).catch(() => null),
      ]);
      setResult(r);
      setHistory(h);
    } catch (e) {
      setResultError(e);
    } finally {
      setResultLoading(false);
    }
  }, [submitted]);

  const loadNotifications = useCallback(async () => {
    if (!submitted) return;
    setNotifLoading(true);
    setNotifError(null);
    try {
      const res = await api.get<{ notifications: NotificationRow[] }>(
        `/api/candidate/notifications${qs({ applicationNo: submitted.applicationNo, dob: submitted.dob })}`,
        { token: null },
      );
      setNotifications(res.notifications);
    } catch (e) {
      setNotifError(e);
    } finally {
      setNotifLoading(false);
    }
  }, [submitted]);

  // Fetch the admit card whenever we have a verified lookup.
  useEffect(() => {
    if (!submitted) return;
    void loadCard();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submitted]);

  // Fetch data lazily per tab, then keep loaded data when switching back.
  useEffect(() => {
    if (!submitted) return;
    if (tab === 'result' && !result && !resultLoading) void loadResult();
    if (tab === 'notifications' && (!notifications || notifications.length === 0) && !notifLoading) void loadNotifications();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, submitted]);

  // While a card is queued/generating, poll quietly for a short while.
  useEffect(() => {
    if (!submitted || !card) return;
    const gen = card.generation;
    const generating = !card.card && gen && ['queued', 'processing', 'pending', 'failed'].includes(gen.status);
    if (!generating || pollCount.current > 24) return;
    const t = window.setTimeout(async () => {
      pollCount.current += 1;
      setPolling(true);
      await loadCard(true);
      setPolling(false);
    }, 2000);
    return () => window.clearTimeout(t);
  }, [submitted, card, loadCard]);

  function lookup(e: FormEvent) {
    e.preventDefault();
    const appNo = applicationNo.trim().toUpperCase();
    setFormError(null);
    if (!/^AP-\d{2}-\d{5,}$/i.test(appNo)) {
      setFormError('Enter your application number in the format AP-26-100001.');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
      setFormError('Enter your date of birth.');
      return;
    }
    setLookingUp(true);
    // Verify against the API before showing the portal tabs.
    api
      .get<AdmitCardStatus>(`/api/candidate/admit-card${qs({ applicationNo: appNo, dob })}`, { token: null })
      .then((res) => {
        pollCount.current = 0;
        setCard(res);
        setSubmitted({ applicationNo: appNo, dob });
        setApplicationNo(appNo);
        setSearchParams((prev) => {
          const p = new URLSearchParams(prev);
          p.set('applicationNo', appNo);
          p.set('dob', dob);
          return p;
        }, { replace: true });
      })
      .catch((err) => {
        setFormError(err?.status === 404 ? 'No application matches that number and date of birth. Check both and try again.' : err instanceof Error ? err.message : 'Lookup failed');
      })
      .finally(() => setLookingUp(false));
  }

  function resetLookup() {
    setSubmitted(null);
    setCard(null);
    setResult(null);
    setHistory(null);
    setNotifications(null);
    setCardError(null);
    setResultError(null);
    setNotifError(null);
    pollCount.current = 0;
    setSearchParams((prev) => {
      const p = new URLSearchParams(prev);
      p.delete('applicationNo');
      p.delete('dob');
      p.delete('tab');
      return p;
    }, { replace: true });
    setTab('admit-card');
  }

  async function downloadPdf() {
    if (!submitted) return;
    setDownloading(true);
    try {
      const res = await apiFetch<Response>(
        `/api/candidate/admit-card/pdf${qs({ applicationNo: submitted.applicationNo, dob: submitted.dob })}`,
        { token: null, raw: true },
      );
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `admit-card-${submitted.applicationNo}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast.success('Admit card downloaded', 'Keep a printed copy and a photo ID for exam day.');
    } catch (e) {
      toast.error('Could not download admit card', e instanceof Error ? e.message : String(e));
      void loadCard(true);
    } finally {
      setDownloading(false);
    }
  }

  function fillDemo() {
    setApplicationNo(DEMO_HINT.applicationNo);
    setDob(DEMO_HINT.dob);
    setFormError(null);
  }

  const resultStatusMessage = useMemo(() => {
    if (!result) return null;
    switch (result.status) {
      case 'not_published':
        return { title: 'Results are not published yet', body: 'Nothing is visible before the announced publication time. Check back after the board announces results.' };
      case 'not_evaluated':
        return { title: 'No result record for this application', body: 'Results are published, but your application number has no evaluated result. Contact the board helpdesk if you attended the exam.' };
      case 'invalid_credentials':
        return { title: 'We could not verify these details', body: 'The application number and date of birth did not match our records.' };
      default:
        return null;
    }
  }, [result]);

  const markChanges = result?.result?.markChanges;

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col">
      {/* header */}
      <header className="sticky top-0 z-40 border-b border-border bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-5 sm:px-8">
          <Link to="/" className="flex items-center gap-2.5">
            <BrandMark />
            <span className="text-[15px] font-semibold tracking-[-0.02em] text-slate-900">ParikshaHub</span>
            <span className="hidden text-[13px] text-muted-foreground sm:inline">/ Candidate portal</span>
          </Link>
          <div className="flex items-center gap-3">
            <Link to="/" className="mr-1 hidden items-center gap-1.5 text-[13px] text-muted-foreground transition-colors hover:text-foreground sm:inline-flex">
              <ArrowLeft className="size-3.5" /> Home
            </Link>
            {user?.role === 'candidate' && (
              <>
                <span className="hidden text-xs text-muted-foreground sm:inline">
                  Signed in as <span className="font-medium text-slate-700">{user.name}</span>
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    logout();
                    resetLookup();
                    toast.success('Signed out', 'You can now sign in with another account.');
                  }}
                >
                  Sign out
                </Button>
              </>
            )}
            <Link to="/login">
              <Button variant="outline" size="sm">
                <LockKeyhole className="size-3.5" /> Staff sign in
              </Button>
            </Link>
          </div>
        </div>
      </header>

      {/* hero */}
      <section className="border-b border-border bg-[#f8fafc]">
        <div className="mx-auto max-w-6xl px-5 py-9 sm:px-8 sm:py-11">
          <div className="flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-primary">
            <span className="size-1.5 rounded-full bg-primary" /> Saptagiri State Recruitment Board · Recruitment 2026–27
          </div>
          <h1 className="mt-3 max-w-2xl text-[30px] font-semibold leading-[1.12] tracking-[-0.035em] text-slate-900 sm:text-[36px]">
            Your exam day, in one place.
          </h1>
          <p className="mt-2.5 max-w-xl text-[13px] leading-6 text-slate-600">
            Check your centre and admit card status, download your hall ticket, and look up your published result with a clear explanation of any corrections — no password needed.
          </p>
        </div>
      </section>

      <main className="flex-1 mx-auto w-full max-w-6xl px-5 sm:px-8 py-8 sm:py-10">
        {!submitted ? (
          <div className="grid items-start gap-6 lg:grid-cols-[1fr_1.05fr]">
            {/* lookup card */}
            <Card className="animate-fade-up">
              <CardHeader
                title="Check your status"
                description="Enter the application number from your acknowledgement and your date of birth."
              />
              <CardContent>
                <form onSubmit={lookup} className="space-y-4">
                  <Field label="Application number" hint="e.g. AP-26-100001">
                    <Input
                      autoFocus
                      className="h-10 font-mono uppercase"
                      placeholder="AP-26-100001"
                      value={applicationNo}
                      onChange={(e) => setApplicationNo(e.target.value.toUpperCase())}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </Field>
                  <Field label="Date of birth" hint="As entered on your application">
                    <Input type="date" className="h-10" value={dob} onChange={(e) => setDob(e.target.value)} />
                  </Field>
                  {formError && (
                    <div className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3.5 py-2.5 text-xs leading-5 text-destructive">
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {formError}
                    </div>
                  )}
                  <Button type="submit" size="lg" className="w-full" loading={lookingUp} disabled={!applicationNo || !dob}>
                    <Search className="size-4" /> View my status
                  </Button>
                </form>

                <div className="mt-5 border-t border-border pt-4">
                  <div className="text-[11px] font-medium text-muted-foreground">Exploring the demo?</div>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-[#fafbfc] px-3.5 py-3">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-slate-800">Demo candidate</div>
                      <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                        {DEMO_HINT.applicationNo} · DOB {fmtDate(DEMO_HINT.dob)}
                      </div>
                    </div>
                    <Button type="button" variant="outline" size="sm" onClick={fillDemo}>
                      Use demo details
                    </Button>
                  </div>
                  <div className="mt-2.5 text-[11px] leading-5 text-muted-foreground">
                    Seeded with demo candidates — try a few. Real candidates receive these details on their acknowledgement.
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* what you can do */}
            <Card className="animate-fade-up [animation-delay:100ms]">
              <CardHeader
                title="What you can check here"
                description="Everything a candidate needs after applying — no account required."
              />
              <CardContent className="pt-0">
                <ul className="divide-y divide-border border-t border-border">
                  {[
                    {
                      icon: IdCard,
                      title: 'Admit card status',
                      body: 'See whether your hall ticket is being prepared or ready, and download the latest valid PDF as soon as it is issued.',
                    },
                    {
                      icon: Trophy,
                      title: 'Result & merit rank',
                      body: 'See your rank and marks, with a plain-language note whenever a correction changes your marks.',
                    },
                    {
                      icon: Bell,
                      title: 'Messages sent to you',
                      body: 'We send each alert by SMS first, then WhatsApp, then email — once per update.',
                    },
                  ].map((f) => (
                    <li key={f.title} className="flex items-start gap-3.5 py-4 first:pt-4 last:pb-1">
                      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
                        <f.icon className="size-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold tracking-[-0.01em] text-slate-900">{f.title}</div>
                        <p className="mt-1 text-xs leading-5 text-muted-foreground">{f.body}</p>
                      </div>
                    </li>
                  ))}
                </ul>
                <div className="mt-4 flex items-start gap-2.5 rounded-lg border border-border bg-[#fafbfc] px-3.5 py-3 text-[11.5px] leading-5 text-muted-foreground">
                  <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-primary" />
                  Your lookup uses your application number and date of birth only. Marks and contact details are never shown without both.
                </div>
              </CardContent>
            </Card>
          </div>
        ) : (
          <div className="animate-fade-in space-y-5">
            {/* verified identity bar */}
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-card px-4 py-3.5 sm:px-5">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
                  <UserRound className="size-4" />
                </span>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="truncate text-[15px] font-semibold tracking-[-0.01em] text-slate-900">{card?.applicant.name ?? 'Candidate'}</div>
                    <Badge tone="success" dot>
                      Verified
                    </Badge>
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                    {submitted.applicationNo} · DOB {fmtDate(submitted.dob)}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => void Promise.all([loadCard(true), tab === 'result' ? loadResult() : Promise.resolve(), tab === 'notifications' ? loadNotifications() : Promise.resolve()])}>
                  <RefreshCw className={cn('size-3.5', (cardLoading || resultLoading || notifLoading) && 'animate-spin')} /> Refresh
                </Button>
                <Button variant="ghost" size="sm" onClick={resetLookup}>
                  Check another application
                </Button>
              </div>
            </div>

            <Tabs
              value={tab}
              onChange={changeTab}
              tabs={TABS.map((t) => ({
                value: t.value,
                label: (
                  <span className="inline-flex items-center gap-1.5">
                    {t.value === 'admit-card' && <IdCard className="size-3.5" />}
                    {t.value === 'result' && <Trophy className="size-3.5" />}
                    {t.value === 'notifications' && <Bell className="size-3.5" />}
                    {t.label}
                  </span>
                ),
              }))}
            />

            {/* ------------------------------ Admit card tab ------------------------------ */}
            {tab === 'admit-card' && (
              <div className="grid items-start gap-4 lg:grid-cols-[1.15fr_.85fr]">
                <Card>
                  <CardHeader
                    title="Admit card"
                    description="Your hall ticket is issued only after your fee is confirmed and a seat is allocated."
                    action={
                      card?.card ? (
                        <Badge tone="success" dot>
                          Active
                        </Badge>
                      ) : card?.generation ? (
                        <Badge tone={statusTone(card.generation.status)} dot>
                          {card.generation.status === 'queued' || card.generation.status === 'pending' || card.generation.status === 'processing' || card.generation.status === 'running'
                            ? 'Being prepared'
                            : titleCase(card.generation.status)}
                        </Badge>
                      ) : (
                        <Badge tone="neutral">Not generated</Badge>
                      )
                    }
                  />
                  <CardContent>
                    {cardLoading && !card ? (
                      <div className="space-y-3">
                        <Skeleton className="h-20 rounded-lg" />
                        <Skeleton className="h-28 rounded-lg" />
                      </div>
                    ) : cardError ? (
                      <ErrorState error={cardError} onRetry={() => void loadCard()} />
                    ) : card ? (
                      <div className="space-y-4">
                        {/* journey checklist */}
                        <div className="grid gap-2.5 sm:grid-cols-3">
                          {[
                            {
                              label: 'Fee',
                              value: card.feeStatus === 'paid' ? 'Paid' : card.feeStatus === 'waived' ? 'Waived' : titleCase(card.feeStatus),
                              ok: card.feeStatus === 'paid' || card.feeStatus === 'waived',
                              icon: <CheckCircle2 className="size-3.5" />,
                            },
                            {
                              label: 'Seat allocated',
                              value: card.allocation ? `${card.allocation.centreCode} · Shift ${card.allocation.shiftNo}` : 'Pending',
                              ok: Boolean(card.allocation),
                              icon: <MapPin className="size-3.5" />,
                            },
                            {
                              label: 'Admit card',
                              value: card.card
                                ? 'Issued'
                                : card.generation
                                  ? ['queued', 'pending', 'processing', 'running'].includes(card.generation.status)
                                    ? 'Being prepared'
                                    : titleCase(card.generation.status)
                                  : 'Pending',
                              ok: Boolean(card.card),
                              icon: <IdCard className="size-3.5" />,
                            },
                          ].map((s) => (
                            <div
                              key={s.label}
                              className={cn(
                                'rounded-lg border p-3',
                                s.ok ? 'border-emerald-200 bg-emerald-50/50' : 'border-border bg-[#fafbfc]',
                              )}
                            >
                              <div className={cn('flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.08em]', s.ok ? 'text-emerald-700' : 'text-muted-foreground')}>
                                {s.icon} {s.label}
                              </div>
                              <div className="mt-1 text-[13px] font-medium text-slate-900">{s.value}</div>
                            </div>
                          ))}
                        </div>

                        {card.card ? (
                          <>
                            <div className="overflow-hidden rounded-xl border border-border">
                              <div className="flex items-center justify-between gap-4 bg-[#0f2744] px-4 py-3.5 text-white sm:px-5">
                                <div className="min-w-0">
                                  <div className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-sky-300">Hall ticket</div>
                                  <div className="mt-0.5 truncate text-[15px] font-semibold tracking-[-0.01em]">{card.applicant.name}</div>
                                </div>
                                <div className="shrink-0 text-right">
                                  <div className="text-[10.5px] text-slate-400">Update</div>
                                  <div className="font-mono text-lg font-semibold leading-6">{card.card.version}</div>
                                </div>
                              </div>
                              <div className="grid gap-x-6 gap-y-3.5 p-4 sm:grid-cols-2 sm:p-5">
                                {[
                                  ['Application number', card.applicant.applicationNo, true],
                                  ['Issued on', fmtDateTime(card.card.issuedAt)],
                                  ['Centre', card.allocation ? `${card.allocation.centreCode} · ${card.allocation.centreName}` : '—'],
                                  ['Shift', card.allocation ? `Shift ${card.allocation.shiftNo} · ${fmtDate(card.allocation.examDate, { weekday: 'short' })}` : '—'],
                                  ['Seat type', card.allocation ? titleCase(card.allocation.seatType) : '—'],
                                ].map(([k, v, mono]) => (
                                  <div key={k as string}>
                                    <div className="text-[11px] text-muted-foreground">{k}</div>
                                    <div className={cn('mt-0.5 text-[13px] font-medium text-slate-900', mono && 'font-mono')}>{v}</div>
                                  </div>
                                ))}
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-[#fafbfc] px-4 py-3 sm:px-5">
                                <div className="max-w-md text-[11px] leading-5 text-muted-foreground">
                                  Carry this admit card with a photo ID. The QR code on the PDF is checked at the centre; once a new card is issued, older copies stop working immediately.
                                </div>
                                <Button loading={downloading} onClick={() => void downloadPdf()}>
                                  <Download className="size-3.5" /> Download PDF
                                </Button>
                              </div>
                            </div>
                            {card.allocation && card.card.photoVersion !== card.applicant.photoVersion && (
                              <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs leading-5 text-amber-900">
                                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                                Your photo was updated after this card was issued. A fresh card is being generated automatically; your current card stays valid until the new one replaces it.
                              </div>
                            )}
                          </>
                        ) : (
                          <div className="rounded-xl border border-dashed border-border bg-[#fafbfc] px-5 py-7 text-center">
                            {card.generation ? (
                              <>
                                <div className="mx-auto flex size-9 items-center justify-center rounded-lg bg-accent text-primary">
                                  {polling ? <RefreshCw className="size-4 animate-spin" /> : <Clock3 className="size-4" />}
                                </div>
                                <div className="mt-3 text-[14px] font-semibold text-slate-900">
                                  {['queued', 'pending', 'processing', 'running', 'failed'].includes(card.generation.status)
                                    ? 'Your admit card is being prepared'
                                    : `Your admit card is ${titleCase(card.generation.status)}`}
                                </div>
                                <div className="mx-auto mt-1.5 max-w-md text-xs leading-5 text-muted-foreground">
                                  {card.generation.kind === 'reissue' || card.generation.kind === 'urgent'
                                    ? 'A replacement card is being prepared and will appear here automatically.'
                                    : 'Cards are being generated in batches in the background. This page will update automatically.'}
                                  {polling && ' Checking now…'}
                                </div>
                                <div className="mt-3 text-[11px] text-muted-foreground">
                                  You can keep this page open — we will check for updates for you.
                                </div>
                              </>
                            ) : (
                              <>
                                <div className="mx-auto flex size-9 items-center justify-center rounded-lg bg-slate-100 text-slate-500">
                                  <IdCard className="size-4" />
                                </div>
                                <div className="mt-3 text-[14px] font-semibold text-slate-900">No admit card yet</div>
                                <div className="mx-auto mt-1.5 max-w-md text-xs leading-5 text-muted-foreground">
                                  {card.feeStatus !== 'paid' && card.feeStatus !== 'waived'
                                    ? 'Your fee is not confirmed yet. Once payment is confirmed and a seat is allocated, the board generates your admit card.'
                                    : !card.allocation
                                      ? 'Your fee is confirmed. Your admit card will be generated as soon as a centre and shift are allocated to you.'
                                      : 'Your seat is allocated. Your admit card will be generated in the next round of card generation; check back shortly.'}
                                </div>
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    ) : null}
                  </CardContent>
                </Card>

                <div className="space-y-4">
                  {card?.lastInvalidated && (
                    <Card className="border-amber-200 bg-amber-50/40">
                      <CardContent className="p-4">
                        <div className="flex items-start gap-3">
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-700">
                            <History className="size-4" />
                          </span>
                          <div className="min-w-0">
                            <div className="text-[13px] font-semibold text-slate-900">Earlier card replaced</div>
                            <div className="mt-1 text-xs leading-5 text-slate-600">
                              Card update {card.lastInvalidated.version} is no longer valid{' '}
                              {card.lastInvalidated.invalidatedAt ? `on ${fmtDateTime(card.lastInvalidated.invalidatedAt)}` : ''}
                              {' '}and only your latest card is accepted at the exam centre.
                            </div>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  )}

                  <Card>
                    <CardHeader title="Exam day checklist" />
                    <CardContent className="space-y-3">
                      {[
                        { title: 'Download & print your latest card', body: 'Only your latest card with your current photo is valid at the centre.' },
                        { title: 'Bring a photo ID', body: 'The name and application number must match your admit card.' },
                        { title: 'Reach the centre early', body: 'Reporting closes before the shift begins; check your shift timing on the card.' },
                        { title: 'Accessible seating or scribe', body: 'If requested on your application, the centre makes the arrangement — carry supporting documents if advised.' },
                      ].map((c) => (
                        <div key={c.title} className="flex gap-2.5">
                          <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-primary" />
                          <div>
                            <div className="text-xs font-medium text-slate-800">{c.title}</div>
                            <div className="mt-0.5 text-[11px] leading-4 text-muted-foreground">{c.body}</div>
                          </div>
                        </div>
                      ))}
                    </CardContent>
                  </Card>

                  <div className="flex items-start gap-2.5 rounded-lg border border-border bg-[#fafbfc] px-3.5 py-3 text-[11px] leading-5 text-muted-foreground">
                    <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-primary" />
                    <span>
                      <span className="font-medium text-slate-700">Privacy:</span> this lookup needs both your application number and date of birth, and does not show your contact details or payment information.
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* ------------------------------ Result tab ------------------------------ */}
            {tab === 'result' && (
              <div className="space-y-4">
                {resultLoading && !result ? (
                  <div className="grid items-start gap-4 lg:grid-cols-[1.1fr_.9fr]">
                    <Skeleton className="h-72 rounded-xl" />
                    <Skeleton className="h-72 rounded-xl" />
                  </div>
                ) : resultError ? (
                  <Card>
                    <ErrorState error={resultError} onRetry={() => void loadResult()} />
                  </Card>
                ) : resultStatusMessage ? (
                  <Card>
                    <EmptyState
                      className="py-14"
                      icon={result?.status === 'not_published' ? <Clock3 className="size-5" /> : <FileText className="size-5" />}
                      title={resultStatusMessage.title}
                      description={resultStatusMessage.body}
                      action={
                        <Button variant="outline" size="sm" className="rounded-lg" onClick={() => void loadResult()}>
                          <RefreshCw className="size-3.5" /> Check again
                        </Button>
                      }
                    />
                  </Card>
                ) : result && result.status === 'published' && result.result ? (
                  <>
                    <div className="grid items-start gap-4 lg:grid-cols-[1.1fr_.9fr]">
                      <Card className="overflow-hidden">
                        <div className="relative overflow-hidden bg-[#0f2744] px-5 py-5 text-white sm:px-6">
                          <div className="flex flex-wrap items-start justify-between gap-4">
                            <div>
                              <div className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.1em] text-sky-300">
                                <Trophy className="size-3.5" /> Published result
                              </div>
                              <div className="mt-3 text-xs text-slate-300">Result update {result.revisionNo}</div>
                              <div className="mt-0.5 text-xl font-semibold tracking-[-0.02em]">{result.candidate?.name}</div>
                              <div className="mt-1 font-mono text-[11px] text-slate-400">{result.candidate?.applicationNo}</div>
                            </div>
                            <div className="text-right">
                              <div className="text-[10.5px] font-semibold uppercase tracking-[0.1em] text-slate-400">Merit rank</div>
                              <div className="mt-1 text-[34px] font-semibold leading-9 tracking-[-0.03em] tabular">#{fmtNumber(result.result.rank)}</div>
                              <div className="mt-1 text-[11px] text-slate-400">of {fmtNumber(result.result.totalCandidates)} candidates</div>
                            </div>
                          </div>
                          <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1.5 border-t border-white/10 pt-3.5 text-[11px] text-slate-300">
                            <span className="inline-flex items-center gap-1.5"><Clock3 className="size-3.5" /> Published {fmtDateTime(result.publishedAt)}</span>
                            <span className="inline-flex items-center gap-1.5"><FileText className="size-3.5" /> Shift {result.result.shiftNo}</span>
                            <span className="inline-flex items-center gap-1.5"><ShieldCheck className="size-3.5" /> Same result for every candidate</span>
                          </div>
                        </div>
                        <CardContent className="pt-4">
                          <div className="grid gap-2.5 sm:grid-cols-3">
                            <div className="rounded-lg border border-border bg-[#fafbfc] p-3.5">
                              <div className="text-[11px] text-muted-foreground">Marks used for merit</div>
                              <div className="mt-0.5 text-[22px] font-semibold leading-7 tracking-[-0.02em] text-slate-900 tabular">{Number(result.result.normalisedMarks).toFixed(2)}</div>
                              <div className="mt-0.5 text-[10.5px] text-muted-foreground">Adjusted across shifts</div>
                            </div>
                            <div className="rounded-lg border border-border bg-[#fafbfc] p-3.5">
                              <div className="text-[11px] text-muted-foreground">Raw marks</div>
                              <div className="mt-0.5 text-[22px] font-semibold leading-7 tracking-[-0.02em] text-slate-900 tabular">{Number(result.result.rawMarks).toFixed(2)}</div>
                              <div className="mt-0.5 text-[10.5px] text-muted-foreground">Before shift adjustment</div>
                            </div>
                            <div className="rounded-lg border border-border bg-[#fafbfc] p-3.5">
                              <div className="text-[11px] text-muted-foreground">Wrong answers</div>
                              <div className="mt-0.5 text-[22px] font-semibold leading-7 tracking-[-0.02em] text-slate-900 tabular">{fmtNumber(result.result.wrongCount)}</div>
                              <div className="mt-0.5 text-[10.5px] text-muted-foreground">Correct +1 · wrong −0.25</div>
                            </div>
                          </div>

                          <div className="mt-4 rounded-lg border border-border bg-[#fafbfc] p-4">
                            <div className="text-xs font-medium text-slate-800">Why this result update exists</div>
                            <div className="mt-1 text-xs leading-5 text-muted-foreground">{result.revisionReason ?? 'Initial result publication.'}</div>
                            {result.trace && (
                              <div className="mt-3 grid gap-3 border-t border-border pt-3 text-[11px] sm:grid-cols-3">
                                <div>
                                  <div className="text-muted-foreground">Answer key</div>
                                  <div className="mt-0.5 font-medium text-slate-800">
                                    {result.trace.keyVersion ? `Shift ${result.result.shiftNo} · update ${result.trace.keyVersion.version}` : '—'}
                                  </div>
                                </div>
                                <div>
                                  <div className="text-muted-foreground">Shift adjustment</div>
                                  <div className="mt-0.5 font-medium text-slate-800">
                                    {result.trace.normalisationVersion ? `Update ${result.trace.normalisationVersion.version}` : '—'}
                                  </div>
                                </div>
                                <div>
                                  <div className="text-muted-foreground">Answer sheet</div>
                                  <div className="mt-0.5 truncate font-mono font-medium text-slate-800">{result.trace.sheetId}</div>
                                </div>
                              </div>
                            )}
                          </div>
                        </CardContent>
                      </Card>

                      <div className="space-y-4">
                        {/* mark changes */}
                        <Card>
                          <CardHeader
                            title="What changed for you"
                            description="Corrections applied to your marks, explained."
                            action={<Badge tone={Array.isArray(markChanges) && markChanges.length > 0 ? 'warning' : 'neutral'}>{Array.isArray(markChanges) ? markChanges.length : 0} change(s)</Badge>}
                          />
                          <CardContent className="pt-0">
                            {Array.isArray(markChanges) && markChanges.length > 0 ? (
                              <div className="space-y-2">
                                {markChanges.map((c, i) => {
                                  const delta = typeof c.delta === 'number' ? c.delta : undefined;
                                  return (
                                    <div key={i} className="flex items-start justify-between gap-3 rounded-lg border border-border bg-[#fafbfc] p-3 text-xs">
                                      <div className="min-w-0">
                                        <div className="font-medium text-slate-800">
                                          {c.keyVersion != null ? `Answer key update ${c.keyVersion}` : c.questionNo != null ? `Question ${c.questionNo}` : `Correction ${i + 1}`}
                                        </div>
                                        <div className="mt-0.5 text-[11px] leading-5 text-muted-foreground">
                                          {c.reason ? titleCase(String(c.reason)) : typeof c.delta === 'number' ? (c.delta >= 0 ? 'Marks increased' : 'Marks reduced') : 'Adjusted in this result update'}
                                        </div>
                                      </div>
                                      {delta !== undefined && (
                                        <Badge tone={delta >= 0 ? 'success' : 'danger'}>
                                          {delta >= 0 ? '+' : ''}
                                          {Number(delta).toFixed(2)}
                                        </Badge>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            ) : (
                              <div className="rounded-lg border border-dashed border-border px-4 py-5 text-xs leading-5 text-muted-foreground">
                                No mark change was applied to you in this result update. Any future correction that affects your marks will appear here with its reason.
                              </div>
                            )}
                          </CardContent>
                        </Card>

                        {/* revision history */}
                        <Card>
                          <CardHeader title="Result update history" description="Every published result that includes your application number." />
                          <CardContent className="pt-0">
                            {history && history.revisions.length > 0 ? (
                              <Table>
                                <thead>
                                  <tr>
                                    <Th>Update</Th>
                                    <Th align="right">Rank</Th>
                                    <Th align="right">Raw</Th>
                                    <Th align="right">Merit marks</Th>
                                    <Th className="hidden sm:table-cell">Published</Th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {[...history.revisions].reverse().map((r) => (
                                    <tr key={r.revisionNo} className={cn(r.revisionNo === result.revisionNo && 'bg-accent/30')}>
                                      <Td>
                                        <span className="font-medium">Update {r.revisionNo}</span>
                                        {r.revisionNo === result.revisionNo && <Badge tone="primary" className="ml-2">Current</Badge>}
                                      </Td>
                                      <Td align="right" className="tabular">#{fmtNumber(r.rank)}</Td>
                                      <Td align="right" className="tabular">{Number(r.rawMarks).toFixed(2)}</Td>
                                      <Td align="right" className="tabular font-medium">{Number(r.normalisedMarks).toFixed(2)}</Td>
                                      <Td className="hidden sm:table-cell text-[11px] text-muted-foreground">{fmtDateTime(r.publishedAt)}</Td>
                                    </tr>
                                  ))}
                                </tbody>
                              </Table>
                            ) : (
                              <div className="text-xs text-muted-foreground">No earlier result updates.</div>
                            )}
                          </CardContent>
                        </Card>
                      </div>
                    </div>

                    {history && history.scoreHistory.length > 0 && (
                      <Card className="overflow-hidden">
                        <CardHeader
                          title="Scoring history behind your result"
                          description={history.explanation}
                        />
                        <CardContent className="px-0 pb-0 sm:px-0">
                          <div className="border-t border-border">
                          <Table>
                            <thead>
                              <tr>
                                <Th>When</Th>
                                <Th>Shift</Th>
                                <Th>Key update</Th>
                                <Th>Shift adjustment</Th>
                                <Th align="right">Raw</Th>
                                <Th align="right">Merit marks</Th>
                                <Th className="hidden md:table-cell">Reason</Th>
                              </tr>
                            </thead>
                            <tbody>
                              {history.scoreHistory.map((h, i) => (
                                <tr key={`${h.sheetId}-${i}`}>
                                  <Td className="text-[11px] text-muted-foreground whitespace-nowrap">{fmtDateTime(h.createdAt)}</Td>
                                  <Td>Shift {h.shiftNo}</Td>
                                  <Td>{h.keyVersion != null ? `Update ${h.keyVersion}` : '—'}</Td>
                                  <Td>{h.normalisationVersion != null ? `Update ${h.normalisationVersion}` : '—'}</Td>
                                  <Td align="right" className="tabular">{Number(h.rawMarks).toFixed(2)}</Td>
                                  <Td align="right" className="tabular font-medium">{h.normalisedMarks != null ? Number(h.normalisedMarks).toFixed(2) : '—'}</Td>
                                  <Td className="hidden md:table-cell text-[11px] text-muted-foreground">{h.reason ? titleCase(h.reason) : '—'}</Td>
                                </tr>
                              ))}
                            </tbody>
                          </Table>
                          </div>
                        </CardContent>
                      </Card>
                    )}
                  </>
                ) : null}
              </div>
            )}

            {/* ------------------------------ Notifications tab ------------------------------ */}
            {tab === 'notifications' && (
              <div className="grid items-start gap-4 lg:grid-cols-[1.15fr_.85fr]">
                <Card className="overflow-hidden">
                  <CardHeader
                    title="Messages sent to you"
                    description="Newest first. Each message shows whether it was delivered."
                    action={
                      <Button variant="outline" size="sm" onClick={() => void loadNotifications()} loading={notifLoading}>
                        <RefreshCw className="size-3.5" /> Refresh
                      </Button>
                    }
                  />
                  <CardContent className="px-0 pb-0 sm:px-0">
                    {notifLoading && !notifications ? (
                      <div className="space-y-3 border-t border-border p-4 sm:p-5">
                        {[0, 1, 2].map((i) => (
                          <div key={i} className="flex items-start gap-3">
                            <Skeleton className="size-8 rounded-lg" />
                            <div className="flex-1 space-y-1.5">
                              <Skeleton className="h-3.5 w-48" />
                              <Skeleton className="h-3 w-32" />
                            </div>
                            <Skeleton className="h-5 w-20 rounded-full" />
                          </div>
                        ))}
                      </div>
                    ) : notifError ? (
                      <ErrorState error={notifError} onRetry={() => void loadNotifications()} />
                    ) : !notifications || notifications.length === 0 ? (
                      <EmptyState
                        icon={<Bell />}
                        title="No notifications yet"
                        description="When an admit card is issued or results are published, messages sent to you appear here."
                      />
                    ) : (
                      <div className="divide-y divide-border border-t border-border">
                        {[...notifications].reverse().map((n) => (
                          <div key={n.id} className="flex items-start gap-3 px-4 py-3.5 sm:px-5">
                            <span
                              className={cn(
                                'flex size-8 shrink-0 items-center justify-center rounded-lg',
                                n.status === 'delivered'
                                  ? 'bg-emerald-50 text-emerald-700'
                                  : n.status === 'sent'
                                    ? 'bg-accent text-primary'
                                    : n.status === 'failed'
                                      ? 'bg-red-50 text-red-700'
                                      : 'bg-slate-100 text-slate-500',
                              )}
                            >
                              <ChannelIcon channel={n.channel} />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                <span className="text-[13px] font-medium text-slate-900"><ChannelLabel channel={n.channel} /></span>
                                <span className="text-xs text-muted-foreground">· {titleCase(n.template)}</span>
                              </div>
                              <div className="mt-1 text-[11.5px] leading-5 text-muted-foreground">
                                {n.status === 'delivered'
                                  ? `Delivered ${fmtDateTime(n.deliveredAt ?? n.sentAt)}`
                                  : n.status === 'sent'
                                    ? `Sent ${fmtDateTime(n.sentAt)} · delivery confirmation pending`
                                    : n.status === 'failed'
                                      ? `Could not be delivered${n.sentAt ? ` (${fmtDateTime(n.sentAt)})` : ''} — we will try your next contact method automatically`
                                      : `Scheduled ${fmtDateTime(n.createdAt)}`}
                              </div>
                            </div>
                            <Badge tone={statusTone(n.status)} dot>
                              {titleCase(n.status)}
                            </Badge>
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>

                <div className="space-y-4">
                  <Card>
                    <CardHeader title="Not receiving messages?" />
                    <CardContent className="space-y-3">
                      <p className="text-xs leading-5 text-muted-foreground">
                        We send alerts by SMS first, then WhatsApp, then email. If none of them reach you, check that the mobile number and email on your application are correct.
                      </p>
                      <div className="flex items-start gap-2.5 rounded-lg border border-border bg-[#fafbfc] px-3.5 py-3 text-[11.5px] leading-5 text-muted-foreground">
                        <ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-primary" />
                        Contact the board helpdesk with your application number and they can update your contact details.
                      </div>
                    </CardContent>
                  </Card>
                </div>
              </div>
            )}
          </div>
        )}
      </main>

      <footer className="border-t border-border/70 bg-card/50">
        <div className="mx-auto max-w-6xl px-5 sm:px-8 py-6 flex flex-wrap items-center justify-between gap-3 text-[11px] text-muted-foreground">
          <span>© 2026 ParikshaHub · Saptagiri State Recruitment Board (fictional demonstration).</span>
          <div className="flex items-center gap-4">
            <Link to="/" className="hover:text-foreground transition-colors">Home</Link>
            <Link to="/login" className="hover:text-foreground transition-colors">Staff sign in</Link>
            <span className="inline-flex items-center gap-1.5"><ShieldCheck className="size-3.5" /> Demonstration data only</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
