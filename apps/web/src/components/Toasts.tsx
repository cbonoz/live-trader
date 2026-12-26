import { useEffect } from "react";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
import { cn } from "../lib/format";
import { useWorkspace } from "../state/workspace";

export function Toasts() {
  const toasts = useWorkspace((s) => s.toasts);
  const dismiss = useWorkspace((s) => s.dismissToast);
  return (
    <div className="pointer-events-none fixed bottom-10 right-3 z-[60] flex w-80 flex-col gap-2" aria-live="polite" aria-atomic="false" data-testid="toasts">
      {toasts.map((t) => (
        <ToastItem key={t.id} id={t.id} kind={t.kind} title={t.title} message={t.message} onDismiss={() => dismiss(t.id)} />
      ))}
    </div>
  );
}

function ToastItem({ id, kind, title, message, onDismiss }: { id: string; kind: "info" | "success" | "error" | "warning"; title: string; message?: string; onDismiss: () => void }) {
  useEffect(() => {
    const ms = kind === "error" ? 9000 : 5500;
    const t = setTimeout(onDismiss, ms);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const styles: Record<string, string> = {
    info: "border-info/40 bg-surface text-info",
    success: "border-up/40 bg-surface text-up",
    error: "border-down/40 bg-surface text-down",
    warning: "border-warning/40 bg-surface text-warning",
  };
  const Icon = kind === "success" ? CheckCircle2 : kind === "error" ? XCircle : kind === "warning" ? AlertTriangle : Info;
  return (
    <div className={cn("toast-in pointer-events-auto flex items-start gap-2 rounded-md border px-3 py-2 shadow-xl", styles[kind])} role={kind === "error" ? "alert" : "status"}>
      <Icon size={15} className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="text-xs font-semibold text-text">{title}</div>
        {message && <div className="mt-0.5 break-words text-[11px] text-muted">{message}</div>}
      </div>
      <button type="button" onClick={onDismiss} className="rounded p-0.5 text-muted hover:text-text" aria-label="Dismiss notification">
        <X size={13} />
      </button>
    </div>
  );
}
