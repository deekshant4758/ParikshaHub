import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bell,
  CalendarDays,
  CheckCircle2,
  Clock3,
  Download,
  FileText,
  History,
  IdCard,
  Layers,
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
import { cn, fmtDate, fmtDateTime, fmtNumber, inr, statusTone, titleCase } from '../lib/format';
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
      a.download = `admit-card-${submitted.applicationNo}-v${card?.card?.version ?? '1'}.pdf`;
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
        return { title: 'No result record for this application', body: `Revision ${result.revisionNo ?? ''} is live, but your roll has no evaluated result. Contact the board helpdesk if you attended the exam.` };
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
      <header className="sticky top-0 z-40 glass border-b border-border/70">
        <div className="mx-auto max-w-6xl px-5 sm:px-8 h-16 flex items-center justify-between gap-4">
          <Link to="/" className="flex items-center gap-3">
            <div className="size-10 rounded-xl bg-primary text-primary-foreground flex items-center justify-center shadow-sm">
              <Layers className="size-5" />
            </div>
            <div className="leading-tight">
              <div className="font-semibold text-base tracking-tight">ParikshaHub</div>
              <div className="text-[11px] text-muted-foreground hidden sm:block">Candidate portal</div>
            </div>
          </Link>
          <div className="flex items-center gap-2.5">
            <Link to="/" className="hidden sm:inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors mr-1">
              <ArrowLeft className="size-3.5" /> Home
            </Link>
            <Link to="/login">
              <Button variant="outline" size="sm" className="rounded-full px-4">
                <LockKeyhole className="size-3.5" /> Staff sign in
              </Button>
            </Link>
          </div>
        </div>
      </header>

      {/* hero */}
      <section className="relative border-b border-border/70 bg-card/40 overflow-hidden">
        <div className="absolute inset-0 ledger-grid opacity-50 pointer-events-none" />
        <div className="absolute -top-24 right-0 size-96 rounded-full bg-accent/50 blur-3xl pointer-events-none" />
        <div className="relative mx-auto max-w-6xl px-5 sm:px-8 py-12 sm:py-16">
          <div className="inline-flex items-center gap-2 rounded-full border border-primary/15 bg-card px-3 py-1.5 text-[11px] font-medium text-accent-foreground">
            <ShieldCheck className="size-3.5" /> Saptagiri State Recruitment Board · Recruitment 2026–27
          </div>
          <h1 className="font-semibold text-3xl sm:text-4xl lg:text-[2.75rem] leading-tight tracking-tight mt-4 max-w-2xl text-balance">
            Your exam day, in one place.
          </h1>
          <p className="text-muted-foreground text-sm sm:text-base mt-3 max-w-xl leading-relaxed text-pretty">
            Check your fee, centre and admit card status, download your hall ticket, and look up your published result with a
            clear explanation of any corrections — no password needed.
          </p>
        </div>
      </section>

      <main className="flex-1 mx-auto w-full max-w-6xl px-5 sm:px-8 py-8 sm:py-10">
        {!submitted ? (
          <div className="grid lg:grid-cols-[1fr_1.05fr] gap-8 items-start">
            {/* lookup card */}
            <Card className="rounded-2xl shadow-soft animate-fade-up">
              <CardHeader
                icon={<Search className="size-4" />}
                title="Check your status"
                description="Enter the application number from your acknowledgement and your date of birth."
              />
              <CardContent>
                <form onSubmit={lookup} className="space-y-4">
                  <Field label="Application number" hint="e.g. AP-26-100001">
                    <Input
                      autoFocus
                      className="font-mono uppercase h-11 rounded-xl"
                      placeholder="AP-26-100001"
                      value={applicationNo}
                      onChange={(e) => setApplicationNo(e.target.value.toUpperCase())}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </Field>
                  <Field label="Date of birth" hint="As entered on your application">
                    <Input type="date" className="h-11 rounded-xl" value={dob} onChange={(e) => setDob(e.target.value)} />
                  </Field>
                  {formError && (
                    <div className="rounded-xl border border-destructive/20 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive flex items-start gap-2">
                      <AlertTriangle className="size-3.5 shrink-0 mt-0.5" /> {formError}
                    </div>
                  )}
                  <Button type="submit" size="lg" className="w-full rounded-xl" loading={lookingUp} disabled={!applicationNo || !dob}>
                    <Search className="size-4" /> View my status
                  </Button>
                </form>

                <div className="mt-6 pt-5 border-t border-border/60">
                  <div className="text-[11px] uppercase tracking-wider text-muted-foreground font-medium">Exploring the demo?</div>
                  <div className="mt-2 rounded-xl border border-border/70 bg-muted/30 p-3.5 flex flex-wrap items-center justify-between gap-3">
                    <div className="text-xs">
                      <div className="font-medium">Demo candidate</div>
                      <div className="font-mono text-[11px] text-muted-foreground mt-0.5">
                        {DEMO_HINT.applicationNo} · DOB {fmtDate(DEMO_HINT.dob)}
                      </div>
                    </div>
                    <Button type="button" variant="outline" size="sm" className="rounded-lg" onClick={fillDemo}>
                      Use demo details
                    </Button>
                  </div>
                  <div className="text-[11px] text-muted-foreground mt-2.5 leading-relaxed">
                    Demo data includes 72 simulated candidates, so feel free to try a few. Real candidates receive these details on
                    their acknowledgement.
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* what you can do */}
            <div className="grid gap-4 animate-fade-up [animation-delay:100ms]">
              {[
                {
                  icon: IdCard,
                  title: 'Know your admit card status',
                  body: 'See whether your hall ticket is queued, generated or replaced — and download the latest valid PDF the moment it is ready.',
                  points: ['Active card version & issued date', 'Old cards are invalidated on reissue', 'Download PDF any time'],
                },
                {
                  icon: Trophy,
                  title: 'Look up your result',
                  body: 'See your rank, normalised marks and a plain-language explanation whenever a revised key or normalisation changes your marks.',
                  points: ['Same revision for everyone at the announced minute', 'Mark changes shown step by step', 'Full history of published revisions'],
                },
                {
                  icon: Bell,
                  title: 'See how we reached you',
                  body: 'Every alert is sent on SMS first, then WhatsApp, then email until one reaches you — and never twice on the same channel.',
                  points: ['SMS → WhatsApp → email fallback', 'Delivery status for each attempt', 'No duplicate messages'],
                },
              ].map((f) => (
                <Card key={f.title} className="rounded-2xl">
                  <CardContent className="p-5 flex items-start gap-4">
                    <div className="size-10 rounded-xl bg-accent text-accent-foreground flex items-center justify-center shrink-0">
                      <f.icon className="size-5" />
                    </div>
                    <div className="min-w-0">
                      <h2 className="font-semibold text-base tracking-tight">{f.title}</h2>
                      <p className="text-sm text-muted-foreground leading-relaxed mt-1">{f.body}</p>
                      <ul className="mt-3 space-y-1.5">
                        {f.points.map((p) => (
                          <li key={p} className="text-xs text-muted-foreground flex items-center gap-2">
                            <CheckCircle2 className="size-3.5 text-primary shrink-0" /> {p}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          </div>
        ) : (
          <div className="space-y-6 animate-fade-in">
            {/* verified identity bar */}
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border/70 bg-card px-5 py-4">
              <div className="flex items-center gap-3 min-w-0">
                <div className="size-11 rounded-2xl bg-accent text-accent-foreground flex items-center justify-center shrink-0">
                  <UserRound className="size-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="font-semibold text-lg tracking-tight truncate">{card?.applicant.name ?? 'Candidate'}</div>
                    <Badge tone="success" dot>
                      <ShieldCheck className="size-3" /> Verified
                    </Badge>
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5 font-mono">
                    {submitted.applicationNo} · DOB {fmtDate(submitted.dob)}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2.5">
                <Button variant="outline" size="sm" className="rounded-lg" onClick={() => void Promise.all([loadCard(true), tab === 'result' ? loadResult() : Promise.resolve(), tab === 'notifications' ? loadNotifications() : Promise.resolve()])}>
                  <RefreshCw className={cn('size-3.5', (cardLoading || resultLoading || notifLoading) && 'animate-spin')} /> Refresh
                </Button>
                <Button variant="ghost" size="sm" className="rounded-lg" onClick={resetLookup}>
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
              <div className="grid lg:grid-cols-[1.15fr_.85fr] gap-5 items-start">
                <Card className="rounded-2xl">
                  <CardHeader
                    icon={<IdCard className="size-4" />}
                    title="Admit card"
                    description="Your hall ticket is issued only after your fee is confirmed and a seat is allocated."
                    action={
                      card?.card ? (
                        <Badge tone="success" dot>
                          Active · v{card.card.version}
                        </Badge>
                      ) : card?.generation ? (
                        <Badge tone={statusTone(card.generation.status)} dot>
                          {titleCase(card.generation.status)}
                        </Badge>
                      ) : (
                        <Badge tone="neutral">Not generated</Badge>
                      )
                    }
                  />
                  <CardContent>
                    {cardLoading && !card ? (
                      <div className="space-y-4">
                        <Skeleton className="h-24 rounded-2xl" />
                        <Skeleton className="h-32 rounded-2xl" />
                      </div>
                    ) : cardError ? (
                      <ErrorState error={cardError} onRetry={() => void loadCard()} />
                    ) : card ? (
                      <div className="space-y-5">
                        {/* journey checklist */}
                        <div className="grid sm:grid-cols-3 gap-3">
                          {[
                            {
                              label: 'Fee',
                              value: card.feeStatus === 'paid' ? 'Paid' : card.feeStatus === 'waived' ? 'Waived' : titleCase(card.feeStatus),
                              ok: card.feeStatus === 'paid' || card.feeStatus === 'waived',
                              icon: <CheckCircle2 className="size-4" />,
                            },
                            {
                              label: 'Seat allocated',
                              value: card.allocation ? `${card.allocation.centreCode} · Shift ${card.allocation.shiftNo}` : 'Pending',
                              ok: Boolean(card.allocation),
                              icon: <MapPin className="size-4" />,
                            },
                            {
                              label: 'Admit card',
                              value: card.card ? `Version ${card.card.version}` : card.generation ? titleCase(card.generation.status) : 'Pending',
                              ok: Boolean(card.card),
                              icon: <IdCard className="size-4" />,
                            },
                          ].map((s) => (
                            <div
                              key={s.label}
                              className={cn(
                                'rounded-xl border p-3.5',
                                s.ok ? 'border-emerald-200/80 bg-emerald-50/50' : 'border-border/70 bg-muted/30',
                              )}
                            >
                              <div className={cn('flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider', s.ok ? 'text-emerald-700' : 'text-muted-foreground')}>
                                {s.icon} {s.label}
                              </div>
                              <div className="font-medium text-sm mt-1.5">{s.value}</div>
                            </div>
                          ))}
                        </div>

                        {card.card ? (
                          <>
                            <div className="rounded-2xl border border-border/70 overflow-hidden">
                              <div className="bg-[#0d1926] text-white px-5 py-4 flex items-center justify-between gap-4">
                                <div>
                                  <div className="text-[11px] uppercase tracking-wider text-sky-300 font-medium">Hall ticket</div>
                                  <div className="font-semibold text-lg tracking-tight mt-0.5">{card.applicant.name}</div>
                                </div>
                                <div className="text-right">
                                  <div className="text-[11px] text-slate-400">Version</div>
                                  <div className="font-mono font-semibold text-xl">v{card.card.version}</div>
                                </div>
                              </div>
                              <div className="p-5 grid sm:grid-cols-2 gap-x-6 gap-y-4">
                                {[
                                  ['Application number', card.applicant.applicationNo, true],
                                  ['Issued on', fmtDateTime(card.card.issuedAt)],
                                  ['Centre', card.allocation ? `${card.allocation.centreCode} · ${card.allocation.centreName}` : '—'],
                                  ['Shift', card.allocation ? `Shift ${card.allocation.shiftNo} · ${fmtDate(card.allocation.examDate, { weekday: 'short' })}` : '—'],
                                  ['Seat type', card.allocation ? titleCase(card.allocation.seatType) : '—'],
                                ].map(([k, v, mono]) => (
                                  <div key={k as string}>
                                    <div className="text-[11px] text-muted-foreground">{k}</div>
                                    <div className={cn('text-sm font-medium mt-0.5', mono && 'font-mono')}>{v}</div>
                                  </div>
                                ))}
                              </div>
                              <div className="px-5 py-3.5 bg-muted/40 border-t border-border/60 flex flex-wrap items-center justify-between gap-3">
                                <div className="text-[11px] text-muted-foreground leading-relaxed max-w-sm">
                                  Carry this admit card with a photo ID. The QR code on the PDF is checked at the centre; replaced
                                  versions stop working immediately.
                                </div>
                                <Button className="rounded-xl" loading={downloading} onClick={() => void downloadPdf()}>
                                  <Download className="size-4" /> Download PDF
                                </Button>
                              </div>
                            </div>
                            {card.allocation && card.card.photoVersion !== card.applicant.photoVersion && (
                              <div className="rounded-xl border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-900 flex items-start gap-2">
                                <AlertTriangle className="size-3.5 shrink-0 mt-0.5" />
                                Your photo was updated after this card was issued. A fresh card is being generated automatically; the
                                version above remains valid until the new one replaces it.
                              </div>
                            )}
                          </>
                        ) : (
                          <div className="rounded-2xl border border-dashed border-border bg-muted/20 px-5 py-8 text-center">
                            {card.generation ? (
                              <>
                                <div className="mx-auto size-11 rounded-2xl bg-accent text-accent-foreground flex items-center justify-center">
                                  {polling ? <RefreshCw className="size-5 animate-spin" /> : <Clock3 className="size-5" />}
                                </div>
                                <div className="font-semibold text-base mt-3">
                                  Your admit card is {titleCase(card.generation.status)}
                                </div>
                                <div className="text-xs text-muted-foreground mt-1.5 max-w-md mx-auto leading-relaxed">
                                  {card.generation.kind === 'reissue' || card.generation.kind === 'urgent'
                                    ? 'A reissued card is being prepared in the urgent lane. This page checks quietly for updates.'
                                    : 'Cards are generated in bulk in the background. This page checks quietly for updates.'}
                                  {polling && ' Checking now…'}
                                </div>
                                <div className="text-[11px] text-muted-foreground mt-3">
                                  Batch {card.generation.batchId.slice(0, 8)}… · {titleCase(card.generation.kind)} · batch {titleCase(card.generation.batchStatus)}
                                </div>
                              </>
                            ) : (
                              <>
                                <div className="mx-auto size-11 rounded-2xl bg-muted text-muted-foreground flex items-center justify-center">
                                  <IdCard className="size-5" />
                                </div>
                                <div className="font-semibold text-base mt-3">No admit card yet</div>
                                <div className="text-xs text-muted-foreground mt-1.5 max-w-md mx-auto leading-relaxed">
                                  {card.feeStatus !== 'paid' && card.feeStatus !== 'waived'
                                    ? 'Your fee is not confirmed yet. Once payment is confirmed and a seat is allocated, the board generates your admit card.'
                                    : !card.allocation
                                      ? 'Your fee is confirmed. Your admit card will be generated as soon as a centre and shift are allocated to you.'
                                      : 'You are allocated. The board will generate your admit card in the next bulk run; check back shortly.'}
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
                    <Card className="rounded-2xl border-amber-200/80 bg-amber-50/40">
                      <CardContent className="p-4">
                        <div className="flex items-start gap-3">
                          <div className="size-9 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
                            <History className="size-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="font-medium text-sm">Earlier card version replaced</div>
                            <div className="text-xs text-muted-foreground mt-1 leading-relaxed">
                              Version {card.lastInvalidated.version} was invalidated{' '}
                              {card.lastInvalidated.invalidatedAt ? `on ${fmtDateTime(card.lastInvalidated.invalidatedAt)}` : ''}
                              {card.lastInvalidated.reason ? ` — ${titleCase(card.lastInvalidated.reason)}` : ''}. Only the active
                              version is accepted at the exam centre.
                            </div>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  )}

                  <Card className="rounded-2xl">
                    <CardHeader icon={<CalendarDays className="size-4" />} title="Exam day checklist" />
                    <CardContent className="pt-0 space-y-3">
                      {[
                        { title: 'Download & print the latest card', body: 'Only the active version with the current photo is valid at the centre.' },
                        { title: 'Bring a photo ID', body: 'The name and application number must match your admit card.' },
                        { title: 'Reach the centre early', body: 'Reporting closes before the shift begins; check your shift timing on the card.' },
                        { title: 'Accessible seating or scribe', body: 'If requested on your application, the centre makes the arrangement — carry supporting documents if advised.' },
                      ].map((c) => (
                        <div key={c.title} className="flex gap-2.5">
                          <CheckCircle2 className="size-4 text-primary shrink-0 mt-0.5" />
                          <div>
                            <div className="text-xs font-medium">{c.title}</div>
                            <div className="text-[11px] text-muted-foreground leading-relaxed mt-0.5">{c.body}</div>
                          </div>
                        </div>
                      ))}
                    </CardContent>
                  </Card>

                  <div className="rounded-2xl border border-border/70 bg-muted/30 px-4 py-3.5 text-[11px] text-muted-foreground leading-relaxed">
                    <span className="font-medium text-foreground">Privacy:</span> this lookup needs both your application number and
                    date of birth, and does not show your marks, contact details or payment information.
                  </div>
                </div>
              </div>
            )}

            {/* ------------------------------ Result tab ------------------------------ */}
            {tab === 'result' && (
              <div className="space-y-5">
                {resultLoading && !result ? (
                  <div className="grid lg:grid-cols-[1.1fr_.9fr] gap-5">
                    <Skeleton className="h-72 rounded-2xl" />
                    <Skeleton className="h-72 rounded-2xl" />
                  </div>
                ) : resultError ? (
                  <Card className="rounded-2xl">
                    <ErrorState error={resultError} onRetry={() => void loadResult()} />
                  </Card>
                ) : resultStatusMessage ? (
                  <Card className="rounded-2xl">
                    <EmptyState
                      className="py-16"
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
                    <div className="grid lg:grid-cols-[1.1fr_.9fr] gap-5 items-start">
                      <Card className="rounded-2xl overflow-hidden">
                        <div className="relative bg-[#0d1926] text-white px-6 py-6 overflow-hidden">
                          <div className="absolute inset-0 ledger-grid opacity-[0.08]" />
                          <div className="absolute -right-10 -top-16 size-56 rounded-full bg-primary/40 blur-3xl" />
                          <div className="relative flex flex-wrap items-start justify-between gap-4">
                            <div>
                              <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-sky-300 uppercase tracking-wider">
                                <Trophy className="size-3.5" /> Published result
                              </div>
                              <div className="text-sm text-slate-300 mt-3">Revision {result.revisionNo}</div>
                              <div className="font-semibold text-2xl tracking-tight mt-1">{result.candidate?.name}</div>
                              <div className="font-mono text-xs text-slate-400 mt-1">{result.candidate?.applicationNo}</div>
                            </div>
                            <div className="text-right">
                              <div className="text-[11px] uppercase tracking-wider text-slate-400 font-medium">Merit rank</div>
                              <div className="font-semibold text-4xl tracking-tight tabular mt-1">#{fmtNumber(result.result.rank)}</div>
                              <div className="text-[11px] text-slate-400 mt-1">of {fmtNumber(result.result.totalCandidates)} candidates</div>
                            </div>
                          </div>
                          <div className="relative mt-5 pt-4 border-t border-white/10 flex flex-wrap gap-x-6 gap-y-1.5 text-[11px] text-slate-300">
                            <span className="inline-flex items-center gap-1.5"><Clock3 className="size-3.5" /> Published {fmtDateTime(result.publishedAt)}</span>
                            <span className="inline-flex items-center gap-1.5"><FileText className="size-3.5" /> Shift {result.result.shiftNo}</span>
                            <span className="inline-flex items-center gap-1.5"><ShieldCheck className="size-3.5" /> Same snapshot for every candidate</span>
                          </div>
                        </div>
                        <CardContent className="pt-5">
                          <div className="grid sm:grid-cols-3 gap-3">
                            <div className="rounded-xl border border-border/70 bg-background/60 p-4">
                              <div className="text-[11px] text-muted-foreground">Normalised marks</div>
                              <div className="font-semibold text-2xl tracking-tight tabular mt-1">{Number(result.result.normalisedMarks).toFixed(2)}</div>
                              <div className="text-[11px] text-muted-foreground mt-0.5">Used for merit</div>
                            </div>
                            <div className="rounded-xl border border-border/70 bg-background/60 p-4">
                              <div className="text-[11px] text-muted-foreground">Raw marks</div>
                              <div className="font-semibold text-2xl tracking-tight tabular mt-1">{Number(result.result.rawMarks).toFixed(2)}</div>
                              <div className="text-[11px] text-muted-foreground mt-0.5">Before shift normalisation</div>
                            </div>
                            <div className="rounded-xl border border-border/70 bg-background/60 p-4">
                              <div className="text-[11px] text-muted-foreground">Wrong answers</div>
                              <div className="font-semibold text-2xl tracking-tight tabular mt-1">{fmtNumber(result.result.wrongCount)}</div>
                              <div className="text-[11px] text-muted-foreground mt-0.5">Correct +1 · wrong −0.25</div>
                            </div>
                          </div>

                          <div className="mt-5 rounded-xl border border-border/70 bg-muted/25 p-4">
                            <div className="text-xs font-medium">Why this revision exists</div>
                            <div className="text-xs text-muted-foreground mt-1 leading-relaxed">{result.revisionReason ?? 'Initial result publication.'}</div>
                            {result.trace && (
                              <div className="mt-3 pt-3 border-t border-border/60 grid sm:grid-cols-3 gap-3 text-[11px]">
                                <div>
                                  <div className="text-muted-foreground">Answer key</div>
                                  <div className="font-medium mt-0.5">
                                    {result.trace.keyVersion ? `Shift ${result.result.shiftNo} · version ${result.trace.keyVersion.version} (${titleCase(result.trace.keyVersion.status)})` : '—'}
                                  </div>
                                </div>
                                <div>
                                  <div className="text-muted-foreground">Normalisation</div>
                                  <div className="font-medium mt-0.5">
                                    {result.trace.normalisationVersion ? `Version ${result.trace.normalisationVersion.version}` : '—'}
                                  </div>
                                </div>
                                <div>
                                  <div className="text-muted-foreground">Answer sheet</div>
                                  <div className="font-mono font-medium mt-0.5 truncate">{result.trace.sheetId}</div>
                                </div>
                              </div>
                            )}
                          </div>
                        </CardContent>
                      </Card>

                      <div className="space-y-4">
                        {/* mark changes */}
                        <Card className="rounded-2xl">
                          <CardHeader
                            icon={<History className="size-4" />}
                            title="What changed for you"
                            description="Corrections applied to your marks, explained."
                            action={<Badge tone={Array.isArray(markChanges) && markChanges.length > 0 ? 'warning' : 'neutral'}>{Array.isArray(markChanges) ? markChanges.length : 0} change(s)</Badge>}
                          />
                          <CardContent className="pt-0">
                            {Array.isArray(markChanges) && markChanges.length > 0 ? (
                              <div className="space-y-2.5">
                                {markChanges.map((c, i) => {
                                  const delta = typeof c.delta === 'number' ? c.delta : undefined;
                                  return (
                                    <div key={i} className="rounded-xl border border-border/70 bg-background/60 p-3.5 text-xs flex items-start justify-between gap-3">
                                      <div className="min-w-0">
                                        <div className="font-medium">
                                          {c.keyVersion != null ? `Answer key version ${c.keyVersion}` : c.questionNo != null ? `Question ${c.questionNo}` : `Correction ${i + 1}`}
                                        </div>
                                        <div className="text-[11px] text-muted-foreground mt-0.5 leading-relaxed">
                                          {c.reason ? titleCase(String(c.reason)) : typeof c.delta === 'number' ? (c.delta >= 0 ? 'Marks increased' : 'Marks reduced') : 'Adjusted in this revision'}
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
                              <div className="rounded-xl border border-dashed border-border px-4 py-5 text-xs text-muted-foreground leading-relaxed">
                                No mark change was applied to you in this revision. Any future correction that affects your marks will
                                appear here with its reason.
                              </div>
                            )}
                          </CardContent>
                        </Card>

                        {/* revision history */}
                        <Card className="rounded-2xl">
                          <CardHeader icon={<FileText className="size-4" />} title="Published revision history" description="Every published snapshot that includes your roll number." />
                          <CardContent className="pt-0">
                            {history && history.revisions.length > 0 ? (
                              <Table>
                                <thead>
                                  <tr>
                                    <Th>Revision</Th>
                                    <Th align="right">Rank</Th>
                                    <Th align="right">Raw</Th>
                                    <Th align="right">Normalised</Th>
                                    <Th className="hidden sm:table-cell">Published</Th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {[...history.revisions].reverse().map((r) => (
                                    <tr key={r.revisionNo} className={cn(r.revisionNo === result.revisionNo && 'bg-accent/30')}>
                                      <Td>
                                        <span className="font-medium">v{r.revisionNo}</span>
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
                              <div className="text-xs text-muted-foreground">No earlier revisions.</div>
                            )}
                          </CardContent>
                        </Card>
                      </div>
                    </div>

                    {history && history.scoreHistory.length > 0 && (
                      <Card className="rounded-2xl">
                        <CardHeader
                          icon={<History className="size-4" />}
                          title="Scoring history behind your result"
                          description={history.explanation}
                        />
                        <CardContent className="pt-0">
                          <Table>
                            <thead>
                              <tr>
                                <Th>When</Th>
                                <Th>Shift</Th>
                                <Th>Answer key</Th>
                                <Th>Normalisation</Th>
                                <Th align="right">Raw</Th>
                                <Th align="right">Normalised</Th>
                                <Th className="hidden md:table-cell">Reason</Th>
                              </tr>
                            </thead>
                            <tbody>
                              {history.scoreHistory.map((h, i) => (
                                <tr key={`${h.sheetId}-${i}`}>
                                  <Td className="text-[11px] text-muted-foreground whitespace-nowrap">{fmtDateTime(h.createdAt)}</Td>
                                  <Td>Shift {h.shiftNo}</Td>
                                  <Td>{h.keyVersion != null ? `v${h.keyVersion}` : '—'}</Td>
                                  <Td>{h.normalisationVersion != null ? `v${h.normalisationVersion}` : '—'}</Td>
                                  <Td align="right" className="tabular">{Number(h.rawMarks).toFixed(2)}</Td>
                                  <Td align="right" className="tabular font-medium">{h.normalisedMarks != null ? Number(h.normalisedMarks).toFixed(2) : '—'}</Td>
                                  <Td className="hidden md:table-cell text-[11px] text-muted-foreground">{h.reason ? titleCase(h.reason) : '—'}</Td>
                                </tr>
                              ))}
                            </tbody>
                          </Table>
                        </CardContent>
                      </Card>
                    )}
                  </>
                ) : null}
              </div>
            )}

            {/* ------------------------------ Notifications tab ------------------------------ */}
            {tab === 'notifications' && (
              <div className="grid lg:grid-cols-[1.15fr_.85fr] gap-5 items-start">
                <Card className="rounded-2xl">
                  <CardHeader
                    icon={<Bell className="size-4" />}
                    title="Messages sent to you"
                    description="SMS first, then WhatsApp, then email. Each row is one real attempt."
                    action={
                      <Button variant="outline" size="sm" className="rounded-lg" onClick={() => void loadNotifications()} loading={notifLoading}>
                        <RefreshCw className="size-3.5" /> Refresh
                      </Button>
                    }
                  />
                  <CardContent className="pt-0">
                    {notifLoading && !notifications ? (
                      <div className="space-y-3 py-2">
                        {[0, 1, 2].map((i) => (
                          <div key={i} className="flex items-start gap-3">
                            <Skeleton className="size-9 rounded-xl" />
                            <div className="flex-1 space-y-1.5">
                              <Skeleton className="h-3.5 w-48" />
                              <Skeleton className="h-3 w-32" />
                            </div>
                            <Skeleton className="h-6 w-20 rounded-full" />
                          </div>
                        ))}
                      </div>
                    ) : notifError ? (
                      <ErrorState error={notifError} onRetry={() => void loadNotifications()} />
                    ) : !notifications || notifications.length === 0 ? (
                      <EmptyState
                        icon={<Bell className="size-5" />}
                        title="No notifications yet"
                        description="When an admit card is issued, reissued or results are published, we will try to reach you here."
                      />
                    ) : (
                      <div className="divide-y divide-border/60">
                        {[...notifications].reverse().map((n) => (
                          <div key={n.id} className="py-3.5 flex items-start gap-3.5">
                            <div className={cn('size-9 rounded-xl flex items-center justify-center shrink-0', n.status === 'delivered' ? 'bg-emerald-50 text-emerald-700' : n.status === 'sent' ? 'bg-accent text-accent-foreground' : n.status === 'failed' ? 'bg-red-50 text-red-700' : 'bg-muted text-muted-foreground')}>
                              <ChannelIcon channel={n.channel} />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-medium text-sm"><ChannelLabel channel={n.channel} /></span>
                                <span className="text-xs text-muted-foreground">· {titleCase(n.template)}</span>
                              </div>
                              <div className="text-[11px] text-muted-foreground mt-1 leading-relaxed">
                                {n.status === 'delivered'
                                  ? `Delivered ${fmtDateTime(n.deliveredAt ?? n.sentAt)}`
                                  : n.status === 'sent'
                                    ? `Sent ${fmtDateTime(n.sentAt)} · awaiting delivery receipt`
                                    : n.status === 'failed'
                                      ? `Attempt failed${n.sentAt ? ` ${fmtDateTime(n.sentAt)}` : ''} — next channel will be tried`
                                      : `Queued ${fmtDateTime(n.createdAt)}`}
                              </div>
                              <div className="font-mono text-[10px] text-muted-foreground/70 mt-1 break-all">{n.eventKey}</div>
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
                  <Card className="rounded-2xl">
                    <CardHeader icon={<ShieldCheck className="size-4" />} title="How delivery works" />
                    <CardContent className="pt-0 space-y-3">
                      {[
                        { title: '1 · SMS is tried first', body: 'If the SMS vendor accepts and confirms delivery, we stop there.' },
                        { title: '2 · WhatsApp next', body: 'No delivery receipt? The same message is attempted on WhatsApp.' },
                        { title: '3 · Email as the fallback', body: 'If both fail, email is the last channel — so every alert finds a way.' },
                        { title: '4 · Never twice on one channel', body: 'A unique guard on candidate, channel and event means retries cannot duplicate a message.' },
                      ].map((s) => (
                        <div key={s.title} className="flex gap-2.5">
                          <div className="size-6 rounded-lg bg-muted text-muted-foreground flex items-center justify-center shrink-0">
                            <CheckCircle2 className="size-3.5" />
                          </div>
                          <div>
                            <div className="text-xs font-medium">{s.title}</div>
                            <div className="text-[11px] text-muted-foreground leading-relaxed mt-0.5">{s.body}</div>
                          </div>
                        </div>
                      ))}
                    </CardContent>
                  </Card>
                  {(notifications?.length ?? 0) > 0 && (
                    <div className="rounded-2xl border border-border/70 bg-muted/30 px-4 py-3.5 text-[11px] text-muted-foreground leading-relaxed">
                      Not receiving messages? Check that the mobile number and email on your application are correct by contacting
                      the board helpdesk with your application number.
                    </div>
                  )}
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
            <span className="inline-flex items-center gap-1.5"><ShieldCheck className="size-3.5" /> Demo data · simulated vendors</span>
          </div>
        </div>
      </footer>
    </div>
  );
}
