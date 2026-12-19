import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Info,
  Layers,
  Loader2,
  X,
  XCircle,
} from 'lucide-react';
import { cn } from '../lib/format';

/* ------------------------------- Brand -------------------------------- */

export function BrandMark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-white',
        className,
      )}
      aria-hidden
    >
      <Layers className="size-[17px]" strokeWidth={2.25} />
    </span>
  );
}

/* ------------------------------- Button ------------------------------- */

type ButtonVariant = 'default' | 'secondary' | 'outline' | 'ghost' | 'destructive' | 'link';
type ButtonSize = 'sm' | 'md' | 'lg' | 'icon';

const buttonVariants: Record<ButtonVariant, string> = {
  default: 'bg-primary text-primary-foreground border border-primary hover:bg-primary/90',
  secondary: 'bg-secondary text-secondary-foreground border border-border hover:bg-secondary/70',
  outline: 'bg-card text-foreground border border-border hover:bg-muted/70 hover:border-slate-300',
  ghost: 'text-slate-600 hover:bg-muted hover:text-foreground border border-transparent',
  destructive: 'bg-destructive text-destructive-foreground border border-destructive hover:bg-destructive/90',
  link: 'text-primary hover:underline underline-offset-4 p-0 h-auto border-0',
};

const buttonSizes: Record<ButtonSize, string> = {
  sm: 'h-8 px-3 text-xs gap-1.5 rounded-lg',
  md: 'h-9 px-3.5 text-[13px] gap-1.5 rounded-lg',
  lg: 'h-10 px-[18px] text-[13px] gap-2 rounded-lg',
  icon: 'size-9 rounded-lg',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
}

export function Button({
  className,
  variant = 'default',
  size = 'md',
  loading = false,
  disabled,
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      className={cn(
        'inline-flex select-none items-center justify-center whitespace-nowrap font-medium transition-colors duration-150 focus-ring disabled:pointer-events-none disabled:opacity-50',
        buttonVariants[variant],
        buttonSizes[size],
        className,
      )}
      disabled={disabled || loading}
      {...props}
    >
      {loading && <Loader2 className="size-3.5 animate-spin" />}
      {children}
    </button>
  );
}

/* -------------------------------- Card -------------------------------- */

export function Card({ className, children, ...rest }: { className?: string; children: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('rounded-xl border border-border bg-card text-card-foreground', className)} {...rest}>
      {children}
    </div>
  );
}

export function CardHeader({
  className,
  title,
  description,
  action,
  icon,
}: {
  className?: string;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className={cn('flex items-start justify-between gap-4 px-4 pb-3 pt-4 sm:px-5', className)}>
      <div className="flex min-w-0 items-start gap-2.5">
        {icon && <span className="mt-0.5 shrink-0 text-muted-foreground">{icon}</span>}
        <div className="min-w-0">
          <div className="text-[13.5px] font-semibold tracking-[-0.01em] text-foreground">{title}</div>
          {description && <div className="mt-0.5 text-xs leading-5 text-muted-foreground">{description}</div>}
        </div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}

export function CardContent({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('px-4 pb-4 sm:px-5 sm:pb-5', className)}>{children}</div>;
}

export function CardFooter({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn('flex items-center gap-3 border-t border-border bg-[#fafbfc] px-4 py-3 sm:px-5', className)}>
      {children}
    </div>
  );
}

/* -------------------------------- Badge ------------------------------- */

export type BadgeTone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'violet' | 'outline';

const badgeTones: Record<BadgeTone, string> = {
  neutral: 'bg-slate-100 text-slate-600 border-slate-200/80',
  primary: 'bg-accent text-accent-foreground border-primary/15',
  success: 'bg-emerald-50 text-emerald-700 border-emerald-200/70',
  warning: 'bg-amber-50 text-amber-800 border-amber-200/80',
  danger: 'bg-red-50 text-red-700 border-red-200/80',
  violet: 'bg-violet-50 text-violet-700 border-violet-200/70',
  outline: 'bg-transparent text-muted-foreground border-border',
};

export function Badge({
  tone = 'neutral',
  className,
  children,
  dot = false,
}: {
  tone?: BadgeTone;
  className?: string;
  children: ReactNode;
  dot?: boolean;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4',
        badgeTones[tone],
        className,
      )}
    >
      {dot && <span className="size-1.5 rounded-full bg-current opacity-75" />}
      {children}
    </span>
  );
}

/* -------------------------------- Inputs ------------------------------ */

export function Label({ className, children, htmlFor, hint }: { className?: string; children: ReactNode; htmlFor?: string; hint?: ReactNode }) {
  return (
    <label htmlFor={htmlFor} className={cn('mb-1.5 flex items-center justify-between gap-2 text-xs font-medium text-slate-700', className)}>
      <span>{children}</span>
      {hint && <span className="text-[11px] font-normal text-muted-foreground">{hint}</span>}
    </label>
  );
}

const fieldBase =
  'w-full rounded-lg border border-input bg-card px-3 text-[13px] text-foreground placeholder:text-muted-foreground/65 transition-colors focus-ring disabled:bg-muted/60 disabled:opacity-70';

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(fieldBase, 'h-9', className)} {...props} />;
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(fieldBase, 'min-h-[84px] resize-y py-2', className)} {...props} />;
}

export function Select({ className, children, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className="relative">
      <select className={cn(fieldBase, 'h-9 appearance-none pr-8', className)} {...props}>
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
    </div>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
  className,
}: {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      {label && <Label hint={hint}>{label}</Label>}
      {children}
      {error && <div className="mt-1.5 text-xs text-destructive">{error}</div>}
    </div>
  );
}

/* ------------------------------ Containers ---------------------------- */

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  icon,
}: {
  eyebrow?: ReactNode;
  title: string;
  description?: string;
  actions?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
      <div className="min-w-0">
        {eyebrow && (
          <div className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-primary">
            {eyebrow}
          </div>
        )}
        <h1 className="mt-1.5 flex items-center gap-2.5 text-[26px] font-semibold leading-8 tracking-[-0.025em] text-slate-900">
          {icon}
          {title}
        </h1>
        {description && <p className="mt-1 max-w-2xl text-[13px] leading-5 text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function StatCard({
  label,
  value,
  icon,
  hint,
  tone = 'default',
  footer,
}: {
  label: string;
  value: ReactNode;
  icon?: ReactNode;
  hint?: ReactNode;
  tone?: 'default' | 'primary' | 'success' | 'warning' | 'danger';
  footer?: ReactNode;
}) {
  const dotTone: Record<string, string> = {
    default: 'bg-slate-300',
    primary: 'bg-primary',
    success: 'bg-emerald-500',
    warning: 'bg-amber-500',
    danger: 'bg-destructive',
  };
  return (
    <Card>
      <CardContent className="p-4 sm:p-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            {tone !== 'default' && <span className={cn('size-1.5 rounded-full', dotTone[tone])} />}
            {label}
          </div>
          {icon && <span className="text-slate-400 [&>svg]:size-4">{icon}</span>}
        </div>
        <div className="mt-2 text-[26px] font-semibold leading-8 tracking-[-0.03em] text-slate-900 tabular">{value}</div>
        {hint && <div className="mt-1.5 text-[11.5px] leading-4 text-muted-foreground">{hint}</div>}
        {footer}
      </CardContent>
    </Card>
  );
}

/* --------------------------------- Tabs ------------------------------- */

export function Tabs({
  tabs,
  value,
  onChange,
  className,
}: {
  tabs: Array<{ value: string; label: ReactNode; count?: number }>;
  value: string;
  onChange: (v: string) => void;
  className?: string;
}) {
  return (
    <div className={cn('inline-flex items-center gap-0.5 rounded-lg border border-border bg-[#f3f5f8] p-0.5', className)}>
      {tabs.map((t) => (
        <button
          key={t.value}
          type="button"
          onClick={() => onChange(t.value)}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors focus-ring',
            value === t.value ? 'border border-border bg-card text-foreground shadow-soft' : 'border border-transparent text-muted-foreground hover:text-foreground',
          )}
        >
          {t.label}
          {t.count !== undefined && (
            <span className={cn('rounded px-1 text-[10px] leading-4 tabular', value === t.value ? 'bg-muted text-slate-600' : 'text-muted-foreground')}>
              {t.count}
            </span>
          )}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------- Progress ----------------------------- */

export function Progress({
  value,
  max = 100,
  className,
  barClassName,
  tone = 'primary',
}: {
  value: number;
  max?: number;
  className?: string;
  barClassName?: string;
  tone?: 'primary' | 'success' | 'warning' | 'danger';
}) {
  const p = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const tones = {
    primary: 'bg-primary',
    success: 'bg-emerald-500',
    warning: 'bg-amber-500',
    danger: 'bg-destructive',
  };
  return (
    <div className={cn('h-1.5 w-full overflow-hidden rounded-full bg-slate-100', className)}>
      <div className={cn('h-full rounded-full transition-[width] duration-500', tones[tone], barClassName)} style={{ width: `${p}%` }} />
    </div>
  );
}

/* ------------------------------ Feedback ------------------------------ */

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn('size-5 animate-spin text-muted-foreground', className)} />;
}

export function LoadingBlock({ label = 'Loading…', className }: { label?: string; className?: string }) {
  return (
    <div className={cn('flex items-center justify-center gap-2.5 py-12 text-[13px] text-muted-foreground', className)}>
      <Spinner className="size-4" />
      {label}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center px-6 py-10 text-center', className)}>
      {icon && <div className="mb-3 flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground [&>svg]:size-4">{icon}</div>}
      <div className="text-[13px] font-medium text-foreground">{title}</div>
      {description && <div className="mt-1 max-w-sm text-xs leading-5 text-muted-foreground">{description}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry, className }: { error: unknown; onRetry?: () => void; className?: string }) {
  const message = error instanceof Error ? error.message : String(error ?? 'Something went wrong');
  return (
    <EmptyState
      className={className}
      icon={<AlertTriangle />}
      title="Could not load this view"
      description={message}
      action={
        onRetry ? (
          <Button variant="outline" size="sm" onClick={onRetry}>
            Try again
          </Button>
        ) : undefined
      }
    />
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-lg bg-slate-100', className)} />;
}

/* ------------------------------- Overlays ----------------------------- */

function useLockBody(open: boolean) {
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);
}

function useEscape(open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
}

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl';
}) {
  useLockBody(open);
  useEscape(open, onClose);
  const titleId = useId();
  if (!open) return null;
  const widths = { sm: 'max-w-md', md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-4xl' };
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6">
      <div className="absolute inset-0 animate-fade-in bg-slate-900/30" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cn(
          'relative z-10 flex max-h-[90vh] w-full animate-fade-up flex-col rounded-xl border border-border bg-card shadow-lift',
          widths[size],
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-border px-5 pb-4 pt-4">
          <div className="min-w-0">
            <div id={titleId} className="text-[15px] font-semibold tracking-[-0.015em] text-foreground">
              {title}
            </div>
            {description && <div className="mt-1 text-xs leading-5 text-muted-foreground">{description}</div>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="-mr-1 -mt-0.5 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-ring"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="scrollbar-thin overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap items-center justify-end gap-2 rounded-b-xl border-t border-border bg-[#fafbfc] px-5 py-3.5">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Drawer({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  width = 'max-w-xl',
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: string;
}) {
  useLockBody(open);
  useEscape(open, onClose);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 animate-fade-in bg-slate-900/25" onClick={onClose} />
      <aside
        role="dialog"
        aria-modal="true"
        className={cn('relative z-10 flex h-full w-full animate-slide-in flex-col border-l border-border bg-card shadow-lift', width)}
      >
        <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <div className="text-[15px] font-semibold tracking-[-0.015em] text-foreground">{title}</div>
            {description && <div className="mt-0.5 text-xs text-muted-foreground">{description}</div>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close panel"
            className="-mr-1 rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-ring"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="scrollbar-thin flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap items-center gap-2 border-t border-border bg-[#fafbfc] px-5 py-3.5">{footer}</div>}
      </aside>
    </div>,
    document.body,
  );
}

/* -------------------------------- Toasts ------------------------------ */

interface Toast {
  id: number;
  title: string;
  description?: string;
  tone: 'success' | 'error' | 'info';
}

interface ToastContextValue {
  push: (t: Omit<Toast, 'id'>) => void;
  success: (title: string, description?: string) => void;
  error: (title: string, description?: string) => void;
  info: (title: string, description?: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const counter = useRef(0);

  const push = useCallback((t: Omit<Toast, 'id'>) => {
    counter.current += 1;
    const id = counter.current;
    setToasts((prev) => [...prev.slice(-3), { ...t, id }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((x) => x.id !== id)), 5200);
  }, []);

  const value = useMemo<ToastContextValue>(
    () => ({
      push,
      success: (title, description) => push({ title, description, tone: 'success' }),
      error: (title, description) => push({ title, description, tone: 'error' }),
      info: (title, description) => push({ title, description, tone: 'info' }),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {createPortal(
        <div className="pointer-events-none fixed bottom-5 right-5 z-[70] flex w-[min(22rem,calc(100vw-2.5rem))] flex-col gap-2">
          {toasts.map((t) => (
            <div
              key={t.id}
              className={cn(
                'pointer-events-auto flex animate-fade-up items-start gap-2.5 rounded-xl border bg-card px-3.5 py-3 shadow-lift',
                t.tone === 'success' && 'border-emerald-200',
                t.tone === 'error' && 'border-red-200',
                t.tone === 'info' && 'border-border',
              )}
            >
              {t.tone === 'success' && <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" />}
              {t.tone === 'error' && <XCircle className="mt-0.5 size-4 shrink-0 text-destructive" />}
              {t.tone === 'info' && <Info className="mt-0.5 size-4 shrink-0 text-primary" />}
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-medium leading-snug text-foreground">{t.title}</div>
                {t.description && <div className="mt-0.5 break-words text-xs leading-5 text-muted-foreground">{t.description}</div>}
              </div>
              <button
                type="button"
                aria-label="Dismiss"
                className="-mr-1 -mt-0.5 rounded p-0.5 text-muted-foreground hover:text-foreground"
                onClick={() => setToasts((prev) => prev.filter((x) => x.id !== t.id))}
              >
                <X className="size-3.5" />
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside ToastProvider');
  return ctx;
}

/* ---------------------------- Data table bits ------------------------- */

export function Table({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className="scrollbar-thin w-full overflow-x-auto">
      <table className={cn('w-full border-collapse text-[12.5px] [&_tbody_tr:last-child_td]:border-b-0', className)}>{children}</table>
    </div>
  );
}

export function Th({ children, className, align = 'left' }: { children?: ReactNode; className?: string; align?: 'left' | 'right' | 'center' }) {
  return (
    <th
      className={cn(
        'whitespace-nowrap border-b border-border bg-[#f8fafc] px-4 py-2.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground',
        align === 'right' && 'text-right',
        align === 'center' && 'text-center',
        align === 'left' && 'text-left',
        className,
      )}
    >
      {children}
    </th>
  );
}

export function Td({ children, className, align = 'left', colSpan }: { children?: ReactNode; className?: string; align?: 'left' | 'right' | 'center'; colSpan?: number }) {
  return (
    <td
      colSpan={colSpan}
      className={cn(
        'border-b border-border/70 px-4 py-3 align-middle text-slate-700',
        align === 'right' && 'text-right',
        align === 'center' && 'text-center',
        className,
      )}
    >
      {children}
    </td>
  );
}

/* ------------------------------ Misc bits ----------------------------- */

export function Avatar({ name, className }: { name: string; className?: string }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => s[0]?.toUpperCase())
    .join('');
  return (
    <div className={cn('flex size-8 shrink-0 items-center justify-center rounded-full bg-accent text-[11px] font-semibold text-accent-foreground', className)}>
      {initials || 'PH'}
    </div>
  );
}

export function Separator({ className }: { className?: string }) {
  return <div className={cn('h-px w-full bg-border', className)} />;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">{children}</kbd>;
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1600);
        } catch {
          /* clipboard may be unavailable */
        }
      }}
      className="rounded text-[11px] text-muted-foreground transition-colors hover:text-foreground focus-ring"
    >
      {copied ? 'Copied' : label}
    </button>
  );
}

