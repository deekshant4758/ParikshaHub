export type Role = 'admin' | 'finance' | 'controller' | 'examiner' | 'candidate';

export interface SessionUser {
  sub: string;
  role: Role;
  name: string;
  applicantId?: string;
}

export type StatusTone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'violet' | 'outline';

/** Maps a backend status string to a badge tone (shared by UI primitives and pages). */
export function statusTone(status: string | null | undefined): StatusTone {
  switch ((status ?? '').toLowerCase()) {
    case 'published':
    case 'paid':
    case 'waived':
    case 'active':
    case 'completed':
    case 'delivered':
    case 'sent':
    case 'scored':
    case 'verified':
    case 'valid':
    case 'upheld':
    case 'success':
    case 'succeeded':
    case 'ok':
      return 'success';
    case 'scheduled':
    case 'pending':
    case 'running':
    case 'queued':
    case 'receiving':
    case 'created':
    case 'manual_review':
    case 'uploaded':
    case 'under review':
    case 'not_published':
    case 'provisional':
      return 'warning';
    case 'failed':
    case 'invalid':
    case 'cancelled':
    case 'superseded':
    case 'rejected':
    case 'absent':
    case 'action required':
    case 'not_evaluated':
    case 'invalid_credentials':
      return 'danger';
    default:
      return 'neutral';
  }
}

export function cn(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(' ');
}

export function fmtNumber(n: number | string | null | undefined) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
  return new Intl.NumberFormat('en-IN').format(Number(n));
}

export function inr(paise: number | null | undefined) {
  if (paise === null || paise === undefined) return '—';
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(Number(paise) / 100);
}

export function inrCompact(paise: number | null | undefined) {
  if (paise === null || paise === undefined) return '—';
  const rupees = Number(paise) / 100;
  return `₹${new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 }).format(rupees)}`;
}

export function pct(part: number, total: number, digits = 0) {
  if (!total) return '0%';
  return `${((part / total) * 100).toFixed(digits)}%`;
}

export function titleCase(s: string | null | undefined) {
  if (!s) return '—';
  return s
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function shortId(id: string | null | undefined, n = 8) {
  if (!id) return '—';
  return id.length > n ? `${id.slice(0, n)}…` : id;
}

export function fmtDate(d: string | Date | null | undefined, opts: Intl.DateTimeFormatOptions = {}) {
  if (!d) return '—';
  const date = typeof d === 'string' ? new Date(d) : d;
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    ...opts,
  }).format(date);
}

export function fmtDateTime(d: string | Date | null | undefined) {
  if (!d) return '—';
  const date = typeof d === 'string' ? new Date(d) : d;
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

export function timeAgo(d: string | Date | null | undefined) {
  if (!d) return '—';
  const date = typeof d === 'string' ? new Date(d) : d;
  const diff = Date.now() - date.getTime();
  if (Number.isNaN(diff)) return '—';
  const abs = Math.abs(diff);
  const mins = Math.round(abs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ${diff >= 0 ? 'ago' : 'from now'}`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ${diff >= 0 ? 'ago' : 'from now'}`;
  return fmtDate(date);
}

export function toLocalInputValue(d: Date) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const DISTRICTS = [
  'Vijayawada',
  'Guntur',
  'Visakhapatnam',
  'Kurnool',
  'Tirupati',
  'Nellore',
  'Rajahmundry',
  'Anantapur',
] as const;

export const POSTS = [
  'Junior Assistant',
  'Senior Assistant',
  'Assistant Engineer',
  'Staff Nurse',
  'Revenue Inspector',
  'Junior Lecturer',
] as const;
