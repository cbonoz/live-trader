import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "../lib/format";

export function Badge({
  children,
  tone = "neutral",
  className,
  title,
  ...rest
}: {
  children: ReactNode;
  tone?: "neutral" | "up" | "down" | "accent" | "warning" | "info" | "forecast" | "muted";
  className?: string;
  title?: string;
} & React.HTMLAttributes<HTMLSpanElement>) {
  const tones: Record<string, string> = {
    neutral: "bg-raised text-text border-border",
    up: "bg-up/15 text-up border-up/30",
    down: "bg-down/15 text-down border-down/30",
    accent: "bg-accent/15 text-accent border-accent/30",
    warning: "bg-warning/15 text-warning border-warning/30",
    info: "bg-info/15 text-info border-info/30",
    forecast: "bg-forecast/15 text-forecast border-forecast/30",
    muted: "bg-raised/60 text-muted border-border",
  };
  return (
    <span title={title} className={cn("inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide leading-none whitespace-nowrap", tones[tone], className)} {...rest}>
      {children}
    </span>
  );
}

export function Button({
  children,
  variant = "secondary",
  size = "md",
  className,
  type = "button",
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "ghost" | "danger" | "success"; size?: "sm" | "md" | "lg" }) {
  const variants: Record<string, string> = {
    primary: "bg-accent text-[#07111f] font-semibold hover:bg-[#8bb9ff] border-accent/60 disabled:bg-accent/40",
    secondary: "bg-raised text-text hover:bg-[#1e2b3a] border-border disabled:text-muted",
    ghost: "bg-transparent text-muted hover:text-text hover:bg-raised border-transparent",
    danger: "bg-down/15 text-down hover:bg-down/25 border-down/40 disabled:opacity-50",
    success: "bg-up/15 text-up hover:bg-up/25 border-up/40 disabled:opacity-50",
  };
  const sizes: Record<string, string> = {
    sm: "px-2 py-1 text-xs",
    md: "px-3 py-1.5 text-sm",
    lg: "px-4 py-2 text-sm",
  };
  return (
    <button type={type} className={cn("inline-flex items-center justify-center gap-1.5 rounded border font-medium transition-colors disabled:cursor-not-allowed", variants[variant], sizes[size], className)} {...rest}>
      {children}
    </button>
  );
}

export function IconButton({
  children,
  label,
  active,
  className,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={cn("inline-flex h-7 w-7 items-center justify-center rounded border border-transparent text-muted transition-colors hover:border-border hover:bg-raised hover:text-text disabled:opacity-40", active && "border-accent/40 bg-accent/15 text-accent hover:bg-accent/20 hover:text-accent", className)}
      {...rest}
    >
      {children}
    </button>
  );
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  children,
  width = "max-w-lg",
  footer,
  hideClose,
  testId,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: ReactNode;
  width?: string;
  footer?: ReactNode;
  hideClose?: boolean;
  testId?: string;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleId = useRef(`modal-title-${Math.random().toString(36).slice(2, 8)}`);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
      if (e.key === "Tab" && dialogRef.current) {
        const focusables = dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])');
        if (!focusables.length) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    requestAnimationFrame(() => {
      const el = dialogRef.current?.querySelector<HTMLElement>("[data-autofocus], button, input, select, textarea");
      el?.focus();
    });
    return () => {
      document.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" role="presentation">
      <div className="absolute inset-0 bg-black/65 backdrop-blur-[1px]" onClick={onClose} aria-hidden="true" />
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId.current} data-testid={testId} className={cn("relative flex max-h-[88vh] w-full flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-2xl fade-in", width)}>
        <div className="flex items-start justify-between gap-4 border-b border-border px-5 py-3.5">
          <div>
            <h2 id={titleId.current} className="text-base font-semibold text-text">
              {title}
            </h2>
            {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
          </div>
          {!hideClose && (
            <IconButton label="Close dialog" onClick={onClose}>
              <X size={16} />
            </IconButton>
          )}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="border-t border-border bg-raised/40 px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

export function Field({ label, hint, children, className }: { label: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <label className={cn("flex flex-col gap-1 text-xs", className)}>
      <span className="font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="text-[11px] text-muted">{hint}</span>}
    </label>
  );
}

export const inputClass =
  "w-full rounded border border-border bg-bg px-2.5 py-1.5 text-sm text-text placeholder:text-muted focus:border-accent focus:outline-none disabled:opacity-50";

export function Toggle({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn("inline-flex h-5 w-9 items-center rounded-full border transition-colors disabled:opacity-40", checked ? "border-accent/60 bg-accent/70" : "border-border bg-raised")}
    >
      <span className={cn("h-3.5 w-3.5 rounded-full bg-white transition-transform", checked ? "translate-x-[18px]" : "translate-x-[3px]")} />
    </button>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, className }: { tabs: Array<{ id: T; label: string; title?: string }>; value: T; onChange: (id: T) => void; className?: string }) {
  return (
    <div role="tablist" className={cn("flex items-center gap-0.5 rounded-md border border-border bg-bg p-0.5", className)}>
      {tabs.map((t) => (
        <button
          key={t.id}
          role="tab"
          type="button"
          aria-selected={value === t.id}
          title={t.title}
          onClick={() => onChange(t.id)}
          className={cn("flex-1 rounded px-2 py-1 text-xs font-medium transition-colors", value === t.id ? "bg-raised text-text shadow-sm" : "text-muted hover:text-text")}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function EmptyState({ title, children, icon }: { title: string; children?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-1.5 rounded border border-dashed border-border px-4 py-6 text-center">
      {icon && <div className="text-muted">{icon}</div>}
      <div className="text-sm font-medium text-text">{title}</div>
      {children && <div className="text-xs text-muted">{children}</div>}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span className={cn("inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-border border-t-accent", className)} aria-hidden="true" />
  );
}
