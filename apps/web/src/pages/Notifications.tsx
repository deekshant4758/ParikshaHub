import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock3,
  Filter,
  Mail,
  MessageCircle,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
  Users,
} from 'lucide-react';
import { api, qs } from '../lib/api';
import { can, useAuth } from '../lib/auth';
import { cn, fmtDateTime, fmtNumber, pct, statusTone, timeAgo, titleCase } from '../lib/format';
import { AppPage } from '../components/StaffLayout';
import {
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

interface Stats {
  queued: number;
  sent: number;
  delivered: number;
  failed: number;
}

interface NotificationRow {
  id: string;
  applicant_id: string;
  application_no: string;
  applicant_name: string;
  event_key: string;
  template: string;
  channel: string;
  status: string;
  created_at: string;
  sent_at: string | null;
  delivered_at: string | null;
  last_error: string | null;
}

interface Coverage {
  totalRows: number;
  applicantsWithNotification: number;
  reached: number;
  duplicateChannels: number;
}

const CHANNELS = [
  { key: 'sms', label: 'SMS', icon: Smartphone, tone: 'bg-sky-50 text-sky-700 border-sky-200/80', body: 'First attempt for every alert.' },
  { key: 'whatsapp', label: 'WhatsApp', icon: MessageCircle, tone: 'bg-emerald-50 text-emerald-700 border-emerald-200/80', body: 'Tried when SMS fails or is not confirmed.' },
  { key: 'email', label: 'Email', icon: Mail, tone: 'bg-violet-50 text-violet-700 border-violet-200/80', body: 'Last fallback so no candidate is missed.' },
];

function ChannelIcon({ channel, className }: { channel: string; className?: string }) {
  const c = channel.toLowerCase();
  if (c.includes('sms')) return <Smartphone className={className} />;
  if (c.includes('whatsapp')) return <MessageCircle className={className} />;
  return <Mail className={className} />;
}

export default function Notifications() {
  const { user } = useAuth();
  const toast = useToast();
  const canOps = can.ops(user?.role);

  const [stats, setStats] = useState<Stats | null>(null);
  const [rows, setRows] = useState<NotificationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [channelFilter, setChannelFilter] = useState('all');
  const [search, setSearch] = useState('');

  // coverage checker
  const [eventKey, setEventKey] = useState('result:1');
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [coverageError, setCoverageError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  const load = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true);
    else setLoading(true);
    setError(null);
    try {
      const [s, n] = await Promise.all([
        api.get<Stats>('/api/admin/notifications/stats'),
        api.get<{ notifications: NotificationRow[] }>('/api/admin/notifications?limit=200'),
      ]);
      setStats(s);
      setRows(n.notifications);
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

  const checkCoverage = useCallback(
    async (key: string) => {
      if (!key.trim()) return;
      setChecking(true);
      setCoverageError(null);
      try {
        const res = await api.get<Coverage>(`/api/admin/notifications/coverage${qs({ eventKey: key.trim() })}`);
        setCoverage(res);
      } catch (e) {
        setCoverage(null);
        setCoverageError(e instanceof Error ? e.message : String(e));
      } finally {
        setChecking(false);
      }
    },
    [],
  );

  async function submitCoverage(e: FormEvent) {
    e.preventDefault();
    await checkCoverage(eventKey);
  }

  const eventKeys = useMemo(() => {
    const keys = new Map<string, number>();
    for (const r of rows) keys.set(r.event_key, (keys.get(r.event_key) ?? 0) + 1);
    return [...keys.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  }, [rows]);

  const byChannel = useMemo(() => {
    const m: Record<string, { total: number; delivered: number; failed: number; sent: number; queued: number }> = {};
    for (const r of rows) {
      const c = r.channel.toLowerCase();
      if (!m[c]) m[c] = { total: 0, delivered: 0, failed: 0, sent: 0, queued: 0 };
      m[c]!.total += 1;
      if (r.status === 'delivered') m[c]!.delivered += 1;
      else if (r.status === 'failed') m[c]!.failed += 1;
      else if (r.status === 'sent') m[c]!.sent += 1;
      else if (r.status === 'queued') m[c]!.queued += 1;
    }
    return m;
  }, [rows]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (channelFilter !== 'all' && r.channel.toLowerCase() !== channelFilter) return false;
      if (!q) return true;
      return `${r.applicant_name} ${r.application_no} ${r.event_key} ${r.template} ${r.channel}`.toLowerCase().includes(q);
    });
  }, [rows, statusFilter, channelFilter, search]);

  const total = stats ? stats.queued + stats.sent + stats.delivered + stats.failed : 0;

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <Bell className="size-4" /> Candidate communications
          </>
        }
        title="Notifications"
        description="Every alert reaches a candidate: SMS is tried first, then WhatsApp, then email — and no channel ever repeats the same event for the same candidate."
        actions={
          <Button variant="outline" className="rounded-xl" onClick={() => void load(true)} loading={refreshing}>
            <RefreshCw className={cn('size-4', refreshing && 'animate-spin')} /> Refresh
          </Button>
        }
      />

      <div className="mt-6 grid gap-4 grid-cols-1 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Total attempts"
          value={loading && !stats ? '—' : fmtNumber(total)}
          icon={<Send className="size-4" />}
          hint="One row per channel attempt per candidate and event"
        />
        <StatCard
          label="Delivered"
          value={loading && !stats ? '—' : fmtNumber(stats?.delivered ?? 0)}
          icon={<CheckCircle2 className="size-4" />}
          tone="success"
          hint={total ? `${pct(stats?.delivered ?? 0, total)} of all attempts confirmed` : 'No attempts yet'}
        />
        <StatCard
          label="Sent · awaiting receipt"
          value={loading && !stats ? '—' : fmtNumber(stats?.sent ?? 0)}
          icon={<Clock3 className="size-4" />}
          tone={stats && stats.sent > 0 ? 'warning' : 'default'}
          hint="Provider accepted; delivery receipt pending"
        />
        <StatCard
          label="Failed calls"
          value={loading && !stats ? '—' : fmtNumber(stats?.failed ?? 0)}
          icon={<AlertTriangle className="size-4" />}
          tone={stats && stats.failed > 0 ? 'danger' : 'default'}
          hint="Fallback channel is attempted next"
        />
      </div>

      {error && rows.length === 0 ? (
        <Card className="mt-6 rounded-2xl">
          <ErrorState error={error} onRetry={() => void load()} />
        </Card>
      ) : (
        <>
          {/* channel ladder */}
          <div className="mt-6 grid gap-4 lg:grid-cols-3">
            {CHANNELS.map((c, i) => {
              const data = byChannel[c.key] ?? { total: 0, delivered: 0, failed: 0, sent: 0, queued: 0 };
              const Icon = c.icon;
              const step = i === 0 ? '1' : i === 1 ? '2' : '3';
              return (
                <Card key={c.key} className="rounded-2xl">
                  <CardContent className="p-5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <div className={cn('size-10 rounded-xl border flex items-center justify-center', c.tone)}>
                          <Icon className="size-5" />
                        </div>
                        <div>
                          <div className="font-semibold text-base tracking-tight flex items-center gap-2">
                            {c.label}
                            <span className="text-[10px] font-mono text-muted-foreground">step {step}</span>
                          </div>
                          <div className="text-[11px] text-muted-foreground">{c.body}</div>
                        </div>
                      </div>
                      {loading && !stats ? <Skeleton className="h-6 w-14 rounded-full" /> : <Badge tone={data.delivered > 0 ? 'success' : data.total > 0 ? 'warning' : 'neutral'}>{fmtNumber(data.total)} attempts</Badge>}
                    </div>
                    <div className="mt-4 grid grid-cols-4 gap-2 text-center">
                      {[
                        { label: 'Delivered', n: data.delivered, cls: 'text-emerald-700' },
                        { label: 'Sent', n: data.sent, cls: 'text-primary' },
                        { label: 'Failed', n: data.failed, cls: 'text-destructive' },
                        { label: 'Queued', n: data.queued, cls: 'text-muted-foreground' },
                      ].map((s) => (
                        <div key={s.label} className="rounded-lg border border-border/60 bg-muted/20 py-2">
                          <div className={cn('font-semibold text-sm tabular', s.cls)}>{fmtNumber(s.n)}</div>
                          <div className="text-[10px] text-muted-foreground">{s.label}</div>
                        </div>
                      ))}
                    </div>
                    {data.total > 0 && (
                      <div className="mt-3">
                        <Progress value={data.delivered} max={Math.max(1, data.total)} tone="success" className="h-1.5" />
                      </div>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>

          <div className="mt-6 grid gap-4 lg:grid-cols-[.95fr_1.05fr] items-start">
            {/* coverage checker */}
            <Card className="rounded-2xl">
              <CardHeader
                icon={<Users className="size-4" />}
                title="Delivery coverage check"
                description="For one event, confirm every candidate who should have been reached has at least one delivered message and no channel duplicated."
              />
              <CardContent className="pt-0">
                <form onSubmit={submitCoverage} className="flex flex-wrap items-end gap-2.5">
                  <Field label="Event key" hint="e.g. result:2 · result:2:merit_list" className="flex-1 min-w-[12rem]">
                    <Input value={eventKey} onChange={(e) => setEventKey(e.target.value)} placeholder="result:1" className="font-mono h-10 rounded-xl" />
                  </Field>
                  <Button type="submit" className="rounded-xl h-10" loading={checking} disabled={!eventKey.trim()}>
                    <ShieldCheck className="size-4" /> Check coverage
                  </Button>
                </form>

                {eventKeys.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {eventKeys.map(([k, n]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => {
                          setEventKey(k);
                          void checkCoverage(k);
                        }}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-mono transition-colors',
                          eventKey === k ? 'border-primary/30 bg-accent text-accent-foreground' : 'border-border/70 bg-muted/30 text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {k} <span className="tabular opacity-60">{n}</span>
                      </button>
                    ))}
                  </div>
                )}

                {coverageError && (
                  <div className="mt-4 rounded-xl border border-destructive/20 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive flex items-start gap-2">
                    <AlertTriangle className="size-3.5 shrink-0 mt-0.5" /> {coverageError}
                  </div>
                )}

                {coverage && (
                  <div className="mt-4 animate-fade-up">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      {[
                        { label: 'Message rows', value: fmtNumber(coverage.totalRows), tone: 'text-foreground' },
                        { label: 'Candidates', value: fmtNumber(coverage.applicantsWithNotification), tone: 'text-foreground' },
                        { label: 'Reached', value: fmtNumber(coverage.reached), tone: 'text-emerald-700' },
                        { label: 'Duplicate channels', value: fmtNumber(coverage.duplicateChannels), tone: coverage.duplicateChannels === 0 ? 'text-emerald-700' : 'text-destructive' },
                      ].map((s) => (
                        <div key={s.label} className="rounded-xl border border-border/70 bg-muted/20 p-3">
                          <div className={cn('font-semibold text-lg tabular', s.tone)}>{s.value}</div>
                          <div className="text-[10px] text-muted-foreground mt-0.5">{s.label}</div>
                        </div>
                      ))}
                    </div>
                    <div
                      className={cn(
                        'mt-3 rounded-xl border px-3.5 py-2.5 text-xs flex items-start gap-2 leading-relaxed',
                        coverage.duplicateChannels === 0
                          ? 'border-emerald-200 bg-emerald-50/60 text-emerald-900'
                          : 'border-destructive/20 bg-destructive/5 text-destructive',
                      )}
                    >
                      {coverage.duplicateChannels === 0 ? <CheckCircle2 className="size-3.5 shrink-0 mt-0.5" /> : <AlertTriangle className="size-3.5 shrink-0 mt-0.5" />}
                      <span>
                        {coverage.duplicateChannels === 0
                          ? `No candidate received the same event twice on one channel. ${fmtNumber(coverage.reached)} of ${fmtNumber(coverage.applicantsWithNotification)} candidate(s) with attempts have a delivered message.`
                          : `${coverage.duplicateChannels} candidate(s) have a duplicate channel row for this event — investigate the dispatch pipeline.`}
                      </span>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* how fallback works */}
            <Card className="rounded-2xl">
              <CardHeader icon={<Bell className="size-4" />} title="How the fallback ladder works" description="Guaranteed coverage with strict once-per-channel delivery." />
              <CardContent className="pt-0 space-y-3">
                {[
                  { title: 'One notification per candidate and event', body: 'When results publish or a card is issued, the candidate gets an SMS attempt first. A queued job dispatches it through the simulated provider.' },
                  { title: 'Receipt decides the next step', body: 'If the provider rejects the send or no delivery receipt arrives before the timeout, the attempt is marked failed and the same message is queued on WhatsApp.' },
                  { title: 'Email is the final safety net', body: 'If both mobile channels fail, email is attempted. At least one delivered row for every candidate is the invariant the coverage check verifies.' },
                  { title: 'Retries cannot duplicate', body: 'A unique key on candidate, channel and event means a redelivered job or replayed consumer event never creates a second message on the same channel.' },
                ].map((s, i) => (
                  <div key={s.title} className="flex gap-3">
                    <div className="size-7 rounded-lg bg-accent text-accent-foreground font-mono text-[11px] font-semibold flex items-center justify-center shrink-0">{i + 1}</div>
                    <div>
                      <div className="text-xs font-medium">{s.title}</div>
                      <div className="text-[11px] text-muted-foreground leading-relaxed mt-0.5">{s.body}</div>
                    </div>
                  </div>
                ))}
                <div className="rounded-xl border border-border/70 bg-muted/25 px-3.5 py-2.5 text-[11px] text-muted-foreground leading-relaxed">
                  Candidate-facing delivery status is visible on the portal under <span className="font-medium text-foreground">Check your status → Notifications</span>. Simulated drop rates can be tuned by an admin in{' '}
                  <span className="font-medium text-foreground">Event log → Simulator</span>.
                </div>
              </CardContent>
            </Card>
          </div>

          {/* attempts table */}
          <Card className="mt-6 rounded-2xl overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-border/60 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
              <div>
                <h2 className="font-semibold text-base tracking-tight flex items-center gap-2">
                  <Send className="size-4 text-muted-foreground" /> Recent notification attempts
                </h2>
                <p className="text-xs text-muted-foreground mt-0.5">Newest first. Each row is one provider attempt for one candidate, channel and event.</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Tabs
                  value={statusFilter}
                  onChange={setStatusFilter}
                  tabs={[
                    { value: 'all', label: 'All' },
                    { value: 'delivered', label: 'Delivered' },
                    { value: 'sent', label: 'Sent' },
                    { value: 'failed', label: 'Failed' },
                    { value: 'queued', label: 'Queued' },
                  ]}
                />
                <div className="relative">
                  <Filter className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
                  <select
                    value={channelFilter}
                    onChange={(e) => setChannelFilter(e.target.value)}
                    className="pl-8 pr-7 h-9 rounded-xl border border-border bg-card text-xs focus-ring appearance-none min-w-[8.5rem]"
                  >
                    <option value="all">All channels</option>
                    <option value="sms">SMS</option>
                    <option value="whatsapp">WhatsApp</option>
                    <option value="email">Email</option>
                  </select>
                </div>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
                  <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Candidate, event key…" className="pl-9 h-9 w-52 rounded-xl text-xs" />
                </div>
              </div>
            </div>

            {loading && rows.length === 0 ? (
              <div className="p-5 space-y-3">
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <Skeleton key={i} className="h-11 rounded-xl" />
                ))}
              </div>
            ) : visible.length === 0 ? (
              <EmptyState
                icon={<Bell className="size-5" />}
                title={rows.length === 0 ? 'No notifications sent yet' : 'No attempts match these filters'}
                description={
                  rows.length === 0
                    ? 'Publish a result or generate admit cards and the notification ladder starts automatically. Every attempt will appear here.'
                    : 'Try another status, channel or clear the search.'
                }
              />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Candidate</Th>
                    <Th>Event</Th>
                    <Th>Channel</Th>
                    <Th>Status</Th>
                    <Th>Timeline</Th>
                    <Th>Provider note</Th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((r) => (
                    <tr key={r.id} className="hover:bg-muted/20 transition-colors">
                      <Td>
                        <div className="text-xs font-medium">{r.applicant_name}</div>
                        <div className="font-mono text-[10px] text-muted-foreground">{r.application_no}</div>
                      </Td>
                      <Td>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[11px]">{r.event_key}</span>
                          <Badge tone="neutral">{titleCase(r.template)}</Badge>
                        </div>
                      </Td>
                      <Td>
                        <span className="inline-flex items-center gap-1.5 text-xs">
                          <ChannelIcon channel={r.channel} className="size-3.5 text-muted-foreground" />
                          {titleCase(r.channel)}
                        </span>
                      </Td>
                      <Td>
                        <Badge tone={statusTone(r.status)} dot>
                          {titleCase(r.status)}
                        </Badge>
                      </Td>
                      <Td>
                        <div className="text-[11px] text-muted-foreground space-y-0.5">
                          <div title={fmtDateTime(r.created_at)}>Queued {timeAgo(r.created_at)}</div>
                          {r.sent_at && <div>Sent {fmtDateTime(r.sent_at)}</div>}
                          {r.delivered_at && <div className="text-emerald-700">Delivered {fmtDateTime(r.delivered_at)}</div>}
                        </div>
                      </Td>
                      <Td className="max-w-[16rem]">
                        {r.last_error ? (
                          <span className="text-[11px] text-destructive leading-relaxed line-clamp-2" title={r.last_error}>
                            {r.last_error}
                          </span>
                        ) : (
                          <span className="text-[11px] text-muted-foreground">—</span>
                        )}
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
            <div className="px-5 py-3 border-t border-border/60 text-[11px] text-muted-foreground flex flex-wrap items-center justify-between gap-2">
              <span>
                Showing {fmtNumber(visible.length)} of {fmtNumber(rows.length)} loaded attempt(s)
                {canOps ? ' · newest 200' : ''}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="size-3.5 text-primary" /> Unique per candidate × channel × event
              </span>
            </div>
          </Card>
        </>
      )}
    </AppPage>
  );
}
