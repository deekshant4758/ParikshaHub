import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock3,
  Mail,
  MessageCircle,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Smartphone,
  Users,
  X,
} from 'lucide-react';
import { api, qs } from '../lib/api';
import { cn, fmtDateTime, fmtNumber, pct, statusTone, timeAgo, titleCase } from '../lib/format';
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
  PageHeader,
  Progress,
  Select,
  Skeleton,
  StatCard,
  Table,
  Tabs,
  Td,
  Th,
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
  { key: 'sms', label: 'SMS', icon: Smartphone, body: 'Tried first for every alert.' },
  { key: 'whatsapp', label: 'WhatsApp', icon: MessageCircle, body: 'Tried when SMS is not delivered.' },
  { key: 'email', label: 'Email', icon: Mail, body: 'Last resort so no candidate is missed.' },
];

function ChannelIcon({ channel, className }: { channel: string; className?: string }) {
  const c = channel.toLowerCase();
  if (c.includes('sms')) return <Smartphone className={className} />;
  if (c.includes('whatsapp')) return <MessageCircle className={className} />;
  return <Mail className={className} />;
}

export default function Notifications() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [rows, setRows] = useState<NotificationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [statusFilter, setStatusFilter] = useState('all');
  const [channelFilter, setChannelFilter] = useState('all');
  const [search, setSearch] = useState('');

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

  const checkCoverage = useCallback(async (key: string) => {
    if (!key.trim()) return;
    setChecking(true);
    setCoverageError(null);
    try {
      setCoverage(await api.get<Coverage>(`/api/admin/notifications/coverage${qs({ eventKey: key.trim() })}`));
    } catch (e) {
      setCoverage(null);
      setCoverageError(e instanceof Error ? e.message : String(e));
    } finally {
      setChecking(false);
    }
  }, []);

  async function submitCoverage(e: FormEvent) {
    e.preventDefault();
    await checkCoverage(eventKey);
  }

  const eventKeys = useMemo(() => {
    const keys = new Map<string, number>();
    for (const r of rows) keys.set(r.event_key, (keys.get(r.event_key) ?? 0) + 1);
    return [...keys.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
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

  const statusCounts = useMemo(() => {
    const c = { all: rows.length, delivered: 0, sent: 0, failed: 0, queued: 0 } as Record<string, number>;
    for (const r of rows) c[r.status] = (c[r.status] ?? 0) + 1;
    return c;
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
  const hasFilters = search !== '' || channelFilter !== 'all' || statusFilter !== 'all';

  return (
    <AppPage>
      <PageHeader
        eyebrow={
          <>
            <Bell className="size-3.5" /> Candidate communications
          </>
        }
        title="Notifications"
        description="Admit card and result alerts go out by SMS, then WhatsApp, then email — without repeating the same update."
        actions={
          <Button variant="outline" onClick={() => void load(true)} disabled={refreshing}>
            <RefreshCw className={cn('size-3.5', refreshing && 'animate-spin')} /> Refresh
          </Button>
        }
      />

      <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          label="Messages sent"
          value={loading && !stats ? '—' : fmtNumber(total)}
          icon={<Send />}
          tone="primary"
          hint="Includes every send attempt"
        />
        <StatCard
          label="Delivered"
          value={loading && !stats ? '—' : fmtNumber(stats?.delivered ?? 0)}
          icon={<CheckCircle2 />}
          tone="success"
          hint={total ? `${pct(stats?.delivered ?? 0, total)} of all messages confirmed` : 'No messages yet'}
        />
        <StatCard
          label="Awaiting confirmation"
          value={loading && !stats ? '—' : fmtNumber(stats?.sent ?? 0)}
          icon={<Clock3 />}
          tone={(stats?.sent ?? 0) > 0 ? 'warning' : 'default'}
          hint="Sent; delivery not confirmed yet"
        />
        <StatCard
          label="Not delivered"
          value={loading && !stats ? '—' : fmtNumber(stats?.failed ?? 0)}
          icon={<AlertTriangle />}
          tone={(stats?.failed ?? 0) > 0 ? 'danger' : 'default'}
          hint={(stats?.failed ?? 0) > 0 ? 'The next contact method is tried automatically' : 'No failed messages'}
        />
      </div>

      {error && rows.length === 0 ? (
        <Card className="mt-4">
          <ErrorState error={error} onRetry={() => void load()} />
        </Card>
      ) : (
        <>
          {/* Channel ladder */}
          <div className="mt-4 grid gap-3 lg:grid-cols-3">
            {CHANNELS.map((c, i) => {
              const data = byChannel[c.key] ?? { total: 0, delivered: 0, failed: 0, sent: 0, queued: 0 };
              const Icon = c.icon;
              return (
                <Card key={c.key}>
                  <CardContent className="p-4 sm:p-5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-primary">
                          <Icon className="size-4" />
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-900">
                            {c.label}
                            <span className="text-[10px] font-normal text-muted-foreground">Try {i + 1}</span>
                          </div>
                          <div className="truncate text-[11px] text-muted-foreground">{c.body}</div>
                        </div>
                      </div>
                      {loading && !stats ? (
                        <Skeleton className="h-6 w-16 rounded-full" />
                      ) : (
                        <Badge tone={data.delivered > 0 ? 'success' : data.total > 0 ? 'warning' : 'neutral'} className="shrink-0">
                          {fmtNumber(data.total)} message{data.total === 1 ? '' : 's'}
                        </Badge>
                      )}
                    </div>
                    <div className="mt-4 flex items-center justify-between text-[11.5px]">
                      <span className="tabular text-slate-600">
                        <span className="font-semibold text-slate-900">{fmtNumber(data.delivered)}</span> delivered
                      </span>
                      <span className="tabular text-muted-foreground">
                        {fmtNumber(data.sent + data.queued)} pending ·{' '}
                        <span className={cn(data.failed > 0 && 'font-medium text-destructive')}>{fmtNumber(data.failed)} failed</span>
                      </span>
                    </div>
                    <Progress
                      value={data.delivered}
                      max={Math.max(1, data.total)}
                      tone={data.failed > 0 && data.delivered === 0 ? 'warning' : 'success'}
                      className="mt-2 h-1.5"
                    />
                  </CardContent>
                </Card>
              );
            })}
          </div>

          {/* Coverage check */}
          <Card className="mt-4">
            <CardHeader
              icon={<Users className="size-4" />}
              title="Delivery coverage"
              description="Check that every candidate for an update received at least one message and was not messaged twice on the same service."
            />
            <CardContent>
              <form onSubmit={submitCoverage} className="flex flex-wrap items-end gap-2.5">
                <Field label="Update code" hint="for example result:1" className="min-w-[12rem] flex-1 sm:max-w-xs">
                  <Input value={eventKey} onChange={(e) => setEventKey(e.target.value)} placeholder="result:1" className="font-mono" />
                </Field>
                <Button type="submit" loading={checking} disabled={!eventKey.trim()}>
                  <ShieldCheck className="size-3.5" /> Check coverage
                </Button>
                {eventKeys.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 sm:ml-2">
                    {eventKeys.map(([k, n]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => {
                          setEventKey(k);
                          void checkCoverage(k);
                        }}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-[10.5px] transition-colors focus-ring',
                          eventKey === k
                            ? 'border-primary/25 bg-accent text-accent-foreground'
                            : 'border-border bg-[#fafbfc] text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {k} <span className="tabular opacity-60">{n}</span>
                      </button>
                    ))}
                  </div>
                )}
              </form>

              {coverageError && (
                <div className="mt-3 flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2.5 text-xs text-destructive">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {coverageError}
                </div>
              )}

              {coverage && (
                <div className="mt-4 animate-fade-up">
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                    {[
                      { label: 'Messages', value: fmtNumber(coverage.totalRows), tone: 'text-slate-900' },
                      { label: 'Candidates', value: fmtNumber(coverage.applicantsWithNotification), tone: 'text-slate-900' },
                      { label: 'Reached', value: fmtNumber(coverage.reached), tone: 'text-emerald-700' },
                      {
                        label: 'Duplicate messages',
                        value: fmtNumber(coverage.duplicateChannels),
                        tone: coverage.duplicateChannels === 0 ? 'text-emerald-700' : 'text-destructive',
                      },
                    ].map((s) => (
                      <div key={s.label} className="rounded-lg border border-border bg-[#fafbfc] px-3.5 py-2.5">
                        <div className={cn('text-[18px] font-semibold leading-6 tracking-[-0.02em] tabular', s.tone)}>{s.value}</div>
                        <div className="text-[11px] text-muted-foreground">{s.label}</div>
                      </div>
                    ))}
                  </div>
                  <div
                    className={cn(
                      'mt-3 flex items-start gap-2 rounded-lg border px-3.5 py-2.5 text-xs leading-5',
                      coverage.duplicateChannels === 0
                        ? 'border-emerald-200 bg-emerald-50/60 text-emerald-900'
                        : 'border-destructive/20 bg-destructive/5 text-destructive',
                    )}
                  >
                    {coverage.duplicateChannels === 0 ? (
                      <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" />
                    ) : (
                      <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                    )}
                    <span>
                      {coverage.duplicateChannels === 0
                        ? `No candidate was messaged twice about this update on the same service. ${fmtNumber(coverage.reached)} of ${fmtNumber(coverage.applicantsWithNotification)} candidate(s) messaged have a delivered message.`
                        : `${coverage.duplicateChannels} candidate(s) were messaged twice about this update on the same service. Review the messages below.`}
                    </span>
                  </div>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Attempts table */}
          <Card className="mt-4 overflow-hidden">
            <div className="flex flex-col gap-3 border-b border-border p-4 xl:flex-row xl:items-center xl:justify-between">
              <div>
                <div className="text-[13.5px] font-semibold tracking-[-0.01em] text-slate-900">Recent messages</div>
                <div className="mt-0.5 text-xs text-muted-foreground">Newest first. One row per message sent to a candidate.</div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Tabs
                  value={statusFilter}
                  onChange={setStatusFilter}
                  tabs={[
                    { value: 'all', label: 'All', count: statusCounts.all },
                    { value: 'delivered', label: 'Delivered', count: statusCounts.delivered },
                    { value: 'sent', label: 'Sent', count: statusCounts.sent },
                    { value: 'failed', label: 'Failed', count: statusCounts.failed },
                    { value: 'queued', label: 'Waiting', count: statusCounts.queued },
                  ]}
                />
                <Select
                  value={channelFilter}
                  onChange={(e) => setChannelFilter(e.target.value)}
                  className="min-w-[8.75rem]"
                  aria-label="Filter by contact method"
                >
                  <option value="all">All methods</option>
                  <option value="sms">SMS</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="email">Email</option>
                </Select>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Candidate, update…"
                    className="w-52 pl-9 pr-8"
                    aria-label="Search notifications"
                  />
                  {search && (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onClick={() => setSearch('')}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                    >
                      <X className="size-3.5" />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {loading && rows.length === 0 ? (
              <div className="space-y-1 p-4">
                {[0, 1, 2, 3, 4, 5].map((i) => (
                  <div key={i} className="flex items-center gap-6 py-2.5">
                    <Skeleton className="h-4 w-40" />
                    <Skeleton className="h-4 w-28" />
                    <Skeleton className="h-4 w-20" />
                    <Skeleton className="h-5 w-20 rounded-full" />
                  </div>
                ))}
              </div>
            ) : visible.length === 0 ? (
              <EmptyState
                icon={<Bell />}
                title={rows.length === 0 ? 'No messages sent yet' : 'No messages match these filters'}
                description={
                  rows.length === 0
                    ? 'Create admit cards or publish a result and every message sent appears here.'
                    : 'Try another status or method, or clear the search.'
                }
                action={
                  hasFilters ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setStatusFilter('all');
                        setChannelFilter('all');
                        setSearch('');
                      }}
                    >
                      Clear filters
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <Th>Candidate</Th>
                    <Th>Event</Th>
                    <Th>Method</Th>
                    <Th>Status</Th>
                    <Th className="hidden md:table-cell">Timeline</Th>
                    <Th className="hidden xl:table-cell">Problem</Th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((r) => (
                    <tr key={r.id} className="transition-colors hover:bg-[#f8fafc]">
                      <Td>
                        <div className="text-[13px] font-medium text-slate-900">{r.applicant_name}</div>
                        <div className="font-mono text-[11px] text-muted-foreground">{r.application_no}</div>
                      </Td>
                      <Td>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[11.5px] text-slate-700">{r.event_key}</span>
                          <Badge tone="neutral">{titleCase(r.template)}</Badge>
                        </div>
                      </Td>
                      <Td>
                        <span className="inline-flex items-center gap-1.5 text-xs text-slate-700">
                          <ChannelIcon channel={r.channel} className="size-3.5 text-muted-foreground" />
                          {titleCase(r.channel)}
                        </span>
                      </Td>
                      <Td>
                        <Badge tone={statusTone(r.status)} dot>
                          {r.status === 'queued' ? 'Waiting' : r.status === 'failed' ? 'Not delivered' : titleCase(r.status)}
                        </Badge>
                      </Td>
                      <Td className="hidden md:table-cell">
                        <div className="space-y-0.5 text-[11px] text-muted-foreground">
                          <div title={fmtDateTime(r.created_at)}>Created {timeAgo(r.created_at)}</div>
                          {r.sent_at && <div>Sent {fmtDateTime(r.sent_at)}</div>}
                          {r.delivered_at && <div className="text-emerald-700">Delivered {fmtDateTime(r.delivered_at)}</div>}
                        </div>
                      </Td>
                      <Td className="hidden max-w-[16rem] xl:table-cell">
                        {r.last_error ? (
                          <span className="line-clamp-2 text-[11px] leading-relaxed text-destructive" title={r.last_error}>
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
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-[#fafbfc] px-4 py-2.5 text-[11px] text-muted-foreground">
              <span>
                Showing {fmtNumber(visible.length)} of {fmtNumber(rows.length)} loaded message(s) · newest 200
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck className="size-3.5 text-primary" /> Only once per candidate and update
              </span>
            </div>
          </Card>
        </>
      )}
    </AppPage>
  );
}
