"use client";

import * as React from "react";
import Link from "next/link";
import { createPortal } from "react-dom";
import { AnimatePresence, MotionConfig, motion, useReducedMotion, animate } from "motion/react";
import { AlertTriangle, Check, CheckCircle2, Circle, Clock, Info, Loader2, X, XCircle } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatINR } from "@/lib/money";
import type { PaymentStatus } from "@/lib/status";

// ------------------------------------------------------------------ Button
type BtnVariant = "primary" | "secondary" | "ghost" | "danger" | "outline";
export const Button = React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: BtnVariant; size?: "sm" | "md"; loading?: boolean }>(
  ({ className, variant = "secondary", size = "md", loading, children, disabled, ...p }, ref) => (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={cn(
        "inline-flex items-center justify-center gap-1.5 rounded-xl font-semibold whitespace-nowrap transition-[background,box-shadow,color,transform] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-px active:translate-y-0 active:scale-[0.97] disabled:opacity-50 disabled:pointer-events-none",
        size === "sm" ? "h-8 px-3 text-[13px]" : "h-10 px-4 text-[13.5px]",
        variant === "primary" && "bg-brand text-white shadow-[0_6px_16px_-8px_rgb(29_29_27/0.6)] hover:bg-brand-600",
        variant === "secondary" && "bg-surface text-ink border border-line hover:border-[#d6d1c6] hover:shadow-[0_4px_12px_-6px_rgb(29_29_27/0.18)]",
        variant === "outline" && "border border-brand/30 text-brand hover:bg-brand-50",
        variant === "ghost" && "text-ink-2 hover:bg-line-soft",
        variant === "danger" && "bg-danger text-white hover:bg-red-700",
        className,
      )}
      {...p}
    >
      {loading && <Loader2 className="size-3.5 animate-spin" />}
      {children}
    </button>
  ),
);
Button.displayName = "Button";

export function ButtonLink({ href, variant = "secondary", className, children }: { href: string; variant?: BtnVariant; className?: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      className={cn(
        "inline-flex h-10 items-center justify-center gap-1.5 rounded-xl px-4 text-[13.5px] font-semibold whitespace-nowrap transition-[background,box-shadow,transform] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] hover:-translate-y-px active:scale-[0.97]",
        variant === "primary" ? "bg-brand text-white shadow-[0_6px_16px_-8px_rgb(29_29_27/0.6)] hover:bg-brand-600" : variant === "ghost" ? "text-ink-2 hover:bg-line-soft" : "border border-line bg-surface text-ink hover:border-[#d6d1c6] hover:shadow-[0_4px_12px_-6px_rgb(29_29_27/0.18)]",
        className,
      )}
    >
      {children}
    </Link>
  );
}

// ------------------------------------------------------------------ Inputs
const field = "h-10 w-full rounded-xl border border-line bg-surface px-3.5 text-[13.5px] text-ink placeholder:text-faint transition-shadow focus:border-brand/50 focus:outline-none focus:ring-3 focus:ring-brand/12 disabled:bg-canvas disabled:text-muted";
export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement> & { invalid?: boolean }>(({ className, invalid, ...p }, ref) => (
  <input ref={ref} className={cn(field, invalid && "border-danger/60 ring-3 ring-danger/10", className)} {...p} />
));
Input.displayName = "Input";
export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...p }, ref) => (
  <textarea ref={ref} className={cn(field, "h-auto min-h-[72px] py-2", className)} {...p} />
));
Textarea.displayName = "Textarea";
export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(({ className, children, ...p }, ref) => (
  <select ref={ref} className={cn(field, "appearance-none bg-[url('data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2212%22 height=%2212%22 viewBox=%220 0 24 24%22 fill=%22none%22 stroke=%22%2364748b%22 stroke-width=%222%22><path d=%22m6 9 6 6 6-6%22/></svg>')] bg-[right_10px_center] bg-no-repeat pr-8", className)} {...p}>
    {children}
  </select>
));
Select.displayName = "Select";

export function Field({ label, hint, error, children, className, required }: { label: string; hint?: React.ReactNode; error?: string | null; children: React.ReactNode; className?: string; required?: boolean }) {
  return (
    <label className={cn("block", className)}>
      <span className="mb-1.5 block text-[12.5px] font-medium text-ink-2">
        {label}
        {required && <span className="text-danger"> *</span>}
      </span>
      {children}
      {error ? <span className="mt-1 block text-[12px] text-danger">{error}</span> : hint ? <span className="mt-1 block text-[12px] text-muted">{hint}</span> : null}
    </label>
  );
}

export function Checkbox({ checked, onChange, label, className }: { checked: boolean; onChange: (v: boolean) => void; label?: React.ReactNode; className?: string }) {
  return (
    <label className={cn("inline-flex cursor-pointer items-center gap-2 text-[13px] text-ink-2 select-none", className)}>
      <span className={cn("grid size-4 place-items-center rounded border transition-colors", checked ? "border-brand bg-brand text-white" : "border-line bg-surface")}>
        {checked && <Check className="size-3" strokeWidth={3} />}
      </span>
      <input type="checkbox" className="sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className="inline-flex items-center gap-2 text-[13px] text-ink-2">
      <span className={cn("relative h-5 w-9 rounded-full transition-colors", checked ? "bg-brand" : "bg-line")}>
        <motion.span layout transition={{ duration: 0.15 }} className={cn("absolute top-0.5 size-4 rounded-full bg-white shadow", checked ? "right-0.5" : "left-0.5")} />
      </span>
      {label}
    </button>
  );
}

// ------------------------------------------------------------------ Card / layout
export function Card({ className, children, ...p }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn("bento-rise rounded-[var(--radius-card)] bg-surface shadow-[var(--shadow-card)]", className)} {...p}>
      {children}
    </div>
  );
}
export function CardHeader({ title, description, action, className }: { title: React.ReactNode; description?: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn("flex items-start justify-between gap-3 px-6 pt-5 pb-3", className)}>
      <div className="min-w-0">
        <h3 className="text-[16px] font-bold tracking-[-0.01em] text-ink">{title}</h3>
        {description && <p className="mt-0.5 text-[12.5px] text-muted">{description}</p>}
      </div>
      {action}
    </div>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-[28px] leading-tight font-bold tracking-[-0.03em] text-ink">{title}</h1>
        {description && <p className="mt-1 text-[13px] text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Pill switcher; the black pill slides to the chosen option. */
export function Segmented<V extends string>({ value, onChange, options, disabled, className, size = "md" }: { value: V; onChange: (v: V) => void; options: { value: V; label: React.ReactNode }[]; disabled?: boolean; className?: string; size?: "sm" | "md" }) {
  const id = React.useId();
  return (
    <div role="tablist" className={cn("inline-flex rounded-full bg-[#e9e5dc] p-1", size === "sm" ? "text-[12.5px]" : "text-[13px]", className)}>
      {options.map((o) => (
        <button key={o.value} type="button" role="tab" aria-selected={value === o.value} disabled={disabled} onClick={() => onChange(o.value)}
          className={cn("relative isolate rounded-full font-medium whitespace-nowrap transition-colors duration-200 disabled:cursor-not-allowed", size === "sm" ? "px-3 py-1" : "px-3.5 py-1.5", value === o.value ? "text-white" : "text-muted hover:text-ink")}>
          {value === o.value && <motion.span layoutId={`seg-${id}`} className="absolute inset-0 -z-10 rounded-full bg-brand shadow-[0_4px_12px_-6px_rgb(29_29_27/0.6)]" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Tabs({ tabs, active, onChange, lead, actions }: { tabs: { id: string; label: string; count?: number; href?: string; end?: boolean; icon?: React.ReactNode }[]; active: string; onChange?: (id: string) => void; lead?: React.ReactNode; actions?: React.ReactNode }) {
  const group = (items: typeof tabs) => (
    <div className="flex min-w-0 gap-1 overflow-x-auto py-0.5">
      {items.map((t) => {
        const inner = (
          <>
            {t.icon && <span className="mr-1.5 inline-flex -translate-y-px align-middle [&_svg]:size-4">{t.icon}</span>}
            {t.label}
            {active === t.id && <motion.span layoutId="tab-pill" className="absolute inset-0 -z-10 rounded-full bg-brand" transition={{ type: "spring", stiffness: 420, damping: 34 }} />}
            {t.count !== undefined && t.count > 0 && <span className={cn("ml-1.5 rounded-full px-1.5 py-px text-[11px] tnum", active === t.id ? "bg-white/20 text-white" : "bg-line text-muted")}>{t.count}</span>}
          </>
        );
        const cls = cn("relative isolate rounded-full px-4 py-2 text-[13.5px] font-medium whitespace-nowrap transition-colors duration-200", active === t.id ? "text-white" : "text-muted hover:bg-line-soft hover:text-ink");
        return t.href ? (
          <Link key={t.id} href={t.href} className={cls} scroll={false}>{inner}</Link>
        ) : (
          <button key={t.id} type="button" onClick={() => onChange?.(t.id)} className={cls}>{inner}</button>
        );
      })}
    </div>
  );
  const start = tabs.filter((t) => !t.end);
  const end = tabs.filter((t) => t.end);
  if (!lead && !actions && !end.length) return <div className="mb-5">{group(start)}</div>;
  return (
    <div className="mb-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">{group(start)}{lead && <div className="w-full sm:w-auto">{lead}</div>}</div>
      {(actions || end.length > 0) && <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-2">{actions}{end.length > 0 && group(end)}</div>}
    </div>
  );
}

// ------------------------------------------------------------------ Status
const STATUS_STYLE: Record<string, { cls: string; icon: React.ElementType; label: string }> = {
  paid: { cls: "bg-paid-bg text-paid", icon: CheckCircle2, label: "Paid" },
  pending: { cls: "bg-pending-bg text-pending", icon: Clock, label: "Pending" },
  partially_paid: { cls: "bg-partial-bg text-partial", icon: Circle, label: "Partially Paid" },
  overdue: { cls: "bg-overdue-bg text-overdue", icon: AlertTriangle, label: "Overdue" },
  draft: { cls: "bg-line-soft text-muted", icon: Circle, label: "Draft" },
  cancelled: { cls: "bg-line-soft text-faint line-through", icon: XCircle, label: "Cancelled" },
  disputed: { cls: "bg-danger-bg text-danger", icon: AlertTriangle, label: "Disputed" },
  reconciled: { cls: "bg-paid-bg text-paid", icon: CheckCircle2, label: "Reconciled" },
  partial: { cls: "bg-partial-bg text-partial", icon: Circle, label: "Partly reconciled" },
  unreconciled: { cls: "bg-pending-bg text-pending", icon: Clock, label: "Unreconciled" },
  excluded: { cls: "bg-line-soft text-muted", icon: Circle, label: "Not business" },
};

/** Status badge: colour plus icon plus text — never colour alone. */
export function StatusBadge({ status, className, label }: { status: PaymentStatus | "overdue" | "disputed" | "reconciled" | "partial" | "unreconciled" | "excluded"; className?: string; label?: string }) {
  const s = STATUS_STYLE[status] ?? STATUS_STYLE.draft;
  const Icon = s.icon;
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium whitespace-nowrap", s.cls, className)}>
      <Icon className="size-3" strokeWidth={2.4} />
      {label ?? s.label}
    </span>
  );
}

export function InvoiceStatusCell({ payment, overdue, disputed, daysOverdue }: { payment: PaymentStatus; overdue: boolean; disputed?: boolean; daysOverdue?: number }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <StatusBadge status={payment} />
      {overdue && <StatusBadge status="overdue" label={daysOverdue ? `Overdue ${daysOverdue}d` : "Overdue"} />}
      {disputed && <StatusBadge status="disputed" />}
    </span>
  );
}

/** Sales are indigo and purchases pink everywhere, so the two never look alike. */
export function TypeBadge({ type, className }: { type: "sales" | "purchase" | string; className?: string }) {
  const sales = type === "sales";
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-semibold whitespace-nowrap", sales ? "bg-sales-bg text-sales ring-1 ring-sales/20" : "bg-purchase-bg text-purchase ring-1 ring-purchase/25", className)}>
      <span className={cn("size-1.5 rounded-full", sales ? "bg-sales" : "bg-purchase")} />
      {sales ? "Sales" : "Purchase"}
    </span>
  );
}

export function Badge({ children, tone = "neutral", className }: { children: React.ReactNode; tone?: "neutral" | "brand" | "warn" | "danger" | "info" | "success"; className?: string }) {
  const tones = { neutral: "bg-line-soft text-ink-2", brand: "bg-brand-50 text-brand", warn: "bg-pending-bg text-pending", danger: "bg-danger-bg text-danger", info: "bg-partial-bg text-partial", success: "bg-paid-bg text-paid" };
  return <span className={cn("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11.5px] font-medium", tones[tone], className)}>{children}</span>;
}

// ------------------------------------------------------------------ Money & counters
export function Money({ value, className, compact, signed, direction }: { value: string | number | null | undefined; className?: string; compact?: boolean; signed?: boolean; direction?: "credit" | "debit" }) {
  const v = direction === "debit" ? `-${value}` : value;
  const txt = formatINR(v ?? 0, { compact });
  return <span className={cn("tnum", direction === "credit" && "text-paid", className)}>{signed && direction === "credit" ? "+" : ""}{txt}</span>;
}

export function AnimatedAmount({ value, className }: { value: string; className?: string }) {
  const reduce = useReducedMotion();
  const ref = React.useRef<HTMLSpanElement>(null);
  const prev = React.useRef(0);
  React.useEffect(() => {
    const target = Number(value);
    const el = ref.current;
    if (!el) return;
    if (reduce || !Number.isFinite(target)) { el.textContent = formatINR(value); return; }
    const controls = animate(prev.current, target, {
      duration: 1.1,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (v) => { el.textContent = formatINR(v.toFixed(2)); },
      onComplete: () => { el.textContent = formatINR(value); },
    });
    prev.current = target;
    return () => controls.stop();
  }, [value, reduce]);
  // display-only animation; the final text is always the exact decimal string
  return <span ref={ref} className={cn("tnum", className)}>{formatINR(value)}</span>;
}

// ------------------------------------------------------------------ Dialog & Sheet
const noop = () => () => {};
/** Renders overlays at the end of <body>, so animated cards and sticky bars can never sit on top of them. */
function Portal({ children }: { children: React.ReactNode }) {
  const mounted = React.useSyncExternalStore(noop, () => true, () => false);
  return mounted ? createPortal(children, document.body) : null;
}

export function Dialog({ open, onClose, title, description, children, footer, wide }: { open: boolean; onClose: () => void; title: string; description?: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode; wide?: boolean }) {
  React.useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, onClose]);
  return (
    <Portal>
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[80] grid place-items-center p-4" role="dialog" aria-modal="true" aria-label={title}>
          <motion.div className="absolute inset-0 bg-[#1d1d1b]/30 backdrop-blur-[3px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.25 }} onClick={onClose} />
          <motion.div
            className={cn("relative flex max-h-[calc(100dvh-2rem)] w-full flex-col overflow-hidden rounded-[22px] bg-surface shadow-[var(--shadow-pop)]", wide ? "max-w-3xl" : "max-w-lg")}
            initial={{ opacity: 0, y: 14, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.97 }}
            transition={{ type: "spring", stiffness: 380, damping: 30 }}
          >
            <div className="flex shrink-0 items-start justify-between gap-4 border-b border-line px-5 py-4">
              <div>
                <h2 className="text-[15px] font-semibold">{title}</h2>
                {description && <p className="mt-0.5 text-[12.5px] text-muted">{description}</p>}
              </div>
              <button onClick={onClose} className="rounded-md p-1 text-muted hover:bg-line-soft" aria-label="Close"><X className="size-4" /></button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
            {footer && <div className="flex shrink-0 justify-end gap-2 border-t border-line bg-canvas/60 px-5 py-3">{footer}</div>}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
    </Portal>
  );
}

export function Sheet({ open, onClose, title, subtitle, children, footer }: { open: boolean; onClose: () => void; title: React.ReactNode; subtitle?: React.ReactNode; children: React.ReactNode; footer?: React.ReactNode }) {
  React.useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [open, onClose]);
  return (
    <Portal>
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-[80]" role="dialog" aria-modal="true">
          <motion.div className="absolute inset-0 bg-[#1d1d1b]/25 backdrop-blur-[3px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.3 }} onClick={onClose} />
          <motion.aside
            className="absolute inset-y-3 right-3 flex w-[calc(100%-1.5rem)] max-w-[560px] flex-col overflow-hidden rounded-[22px] bg-surface shadow-[var(--shadow-pop)]"
            initial={{ x: "105%" }}
            animate={{ x: 0 }}
            exit={{ x: "105%" }}
            transition={{ type: "spring", stiffness: 300, damping: 34 }}
          >
            <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
              <div className="min-w-0">
                <div className="text-[15px] font-semibold">{title}</div>
                {subtitle && <div className="mt-0.5 text-[12.5px] text-muted">{subtitle}</div>}
              </div>
              <button onClick={onClose} className="rounded-md p-1 text-muted hover:bg-line-soft" aria-label="Close"><X className="size-4" /></button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
            {footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
    </Portal>
  );
}

// ------------------------------------------------------------------ Toasts
type Toast = { id: number; tone: "success" | "error" | "info" | "warning"; title: string; body?: string };
const ToastCtx = React.createContext<{ push: (t: Omit<Toast, "id">) => void }>({ push: () => {} });
export const useToast = () => React.useContext(ToastCtx).push;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = React.useState<Toast[]>([]);
  const push = React.useCallback((t: Omit<Toast, "id">) => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x, { ...t, id }]);
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), t.tone === "error" ? 7000 : 4200);
  }, []);
  const icons = { success: CheckCircle2, error: XCircle, info: Info, warning: AlertTriangle };
  const colors = { success: "text-[#86efac]", error: "text-[#fca5a5]", info: "text-[#93c5fd]", warning: "text-[#fcd34d]" };
  return (
    <MotionConfig reducedMotion="user"><ToastCtx.Provider value={{ push }}>
      {children}
      <div className="pointer-events-none fixed bottom-5 left-1/2 z-[90] flex w-[400px] max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col items-center gap-2" aria-live="polite">
        <AnimatePresence initial={false}>
          {items.map((t) => {
            const Icon = icons[t.tone];
            return (
              <motion.div key={t.id} layout initial={{ opacity: 0, y: 24, scale: 0.9 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 12, scale: 0.95 }} transition={{ type: "spring", stiffness: 420, damping: 32 }} className="pointer-events-auto flex w-full gap-3 rounded-2xl bg-[#1d1d1b] p-3.5 text-white shadow-[0_18px_40px_-12px_rgb(0_0_0/0.45)]">
                <Icon className={cn("mt-0.5 size-4 shrink-0", colors[t.tone])} />
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium">{t.title}</div>
                  {t.body && <div className="mt-0.5 text-[12.5px] text-white/70">{t.body}</div>}
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </ToastCtx.Provider></MotionConfig>
  );
}

// ------------------------------------------------------------------ Misc
export function EmptyState({ icon: Icon, title, body, action }: { icon: React.ElementType; title: string; body?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <div className="mb-3 grid size-12 place-items-center rounded-2xl bg-brand-50 text-brand"><Icon className="size-5" /></div>
      <div className="text-[14px] font-semibold">{title}</div>
      {body && <p className="mt-1 max-w-sm text-[13px] text-muted">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn("skeleton h-4", className)} />;
}

export function Stagger({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <motion.div className={className} initial="hidden" animate="show" variants={{ hidden: {}, show: { transition: { staggerChildren: 0.06 } } }}>
      {children}
    </motion.div>
  );
}
export const staggerItem = { hidden: { opacity: 0, y: 18, scale: 0.97 }, show: { opacity: 1, y: 0, scale: 1, transition: { type: "spring" as const, stiffness: 260, damping: 26 } } };

export function Confidence({ value }: { value: number }) {
  const tone = value >= 0.85 ? "success" : value >= 0.6 ? "warn" : "danger";
  const label = value === 0 ? "Not found" : value >= 0.85 ? "High" : value >= 0.6 ? "Check" : "Low";
  return <Badge tone={tone as "success"}>{label}</Badge>;
}

export function SuccessCheck() {
  return (
    <motion.svg viewBox="0 0 52 52" className="size-12 text-paid" initial="hidden" animate="show">
      <motion.circle cx="26" cy="26" r="24" fill="none" stroke="currentColor" strokeWidth="3" variants={{ hidden: { pathLength: 0 }, show: { pathLength: 1, transition: { duration: 0.35 } } }} />
      <motion.path d="M15 27l7 7 15-15" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" variants={{ hidden: { pathLength: 0 }, show: { pathLength: 1, transition: { delay: 0.25, duration: 0.3 } } }} />
    </motion.svg>
  );
}
