import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, BellRing, Pause, Play, Trash, X } from "lucide-react";
import type { Alert, AlertCreate, AlertEvent, AlertKind, AlertParams } from "@livetrader/contracts";
import { apiGet, apiSend, errorMessage } from "../lib/api";
import { cn, fmtPrice, fmtTime, tzForInstrument } from "../lib/format";
import { useMarket, useNow } from "../lib/hooks";
import { useInstrumentsMeta } from "../lib/useInstrumentsMeta";
import { useWorkspace } from "../state/workspace";
import { useInstrument } from "./TopBar";
import { Badge, Button, EmptyState, Field, IconButton, inputClass, Spinner } from "./ui";

const KIND_LABELS: Record<AlertKind, string> = {
  price_cross: "Price crosses level",
  pct_move: "% move vs prior close",
  vwap_cross: "VWAP cross (bar close)",
  rsi: "RSI(14) threshold / cross (bar close)",
  macd_cross: "MACD cross (bar close)",
  volume_spike: "Volume spike (bar close)",
  forecast_prob: "Forecast P(up) threshold",
};

const OPERATOR_LABELS: Record<string, string> = {
  above: "is above",
  below: "is below",
  cross_above: "crosses above",
  cross_below: "crosses below",
  gte: "≥",
  lte: "≤",
};

function defaultParams(kind: AlertKind, currentPrice: number | null): Record<string, string> {
  switch (kind) {
    case "price_cross":
      return { level: currentPrice != null ? String(Number(currentPrice.toFixed(2))) : "", direction: "either" };
    case "pct_move":
      return { thresholdPct: "1" };
    case "vwap_cross":
      return { direction: "either" };
    case "rsi":
      return { operator: "above", threshold: "70" };
    case "macd_cross":
      return { direction: "bullish" };
    case "volume_spike":
      return { multiple: "2", period: "20" };
    case "forecast_prob":
      return { interval: "1m", horizonMinutes: "5", operator: "gte", threshold: "60" };
  }
}

function statusTone(status: Alert["status"]): "up" | "warning" | "muted" | "info" {
  if (status === "active") return "up";
  if (status === "triggered") return "warning";
  if (status === "paused") return "muted";
  return "info";
}

export function AlertsDrawer() {
  const open = useWorkspace((s) => s.alertsOpen);
  const setOpen = useWorkspace((s) => s.setAlertsOpen);
  const focused = useWorkspace((s) => s.focusedInstrumentId);
  const watchlist = useWorkspace((s) => s.watchlist);
  const pushToast = useWorkspace((s) => s.pushToast);
  const setUnreadAlerts = useWorkspace((s) => s.setUnreadAlerts);
  const qc = useQueryClient();
  const now = useNow(1000);
  const alertEvents = useMarket((s) => s.alertEvents);
  const instrumentQ = useInstrument(focused);
  const focusedSymbol = instrumentQ.data?.instrument.symbol ?? focused.split(":")[1] ?? focused;
  const focusedTz = tzForInstrument(instrumentQ.data?.instrument);
  const liveQuote = useMarket((s) => s.quotes[focused]);

  const [instrumentId, setInstrumentId] = useState(focused);
  const [kind, setKind] = useState<AlertKind>("price_cross");
  const [params, setParams] = useState<Record<string, string>>(() => defaultParams("price_cross", null));
  const [oneShot, setOneShot] = useState(true);
  const [cooldownSec, setCooldownSec] = useState("60");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notifPermission, setNotifPermission] = useState<NotificationPermission | "unsupported">(() =>
    typeof Notification !== "undefined" ? Notification.permission : "unsupported",
  );
  const watchMeta = useInstrumentsMeta(watchlist);
  const optionIds = useMemo(() => [...new Set([focused, ...watchlist])], [focused, watchlist]);
  const targetMeta = useInstrumentsMeta([instrumentId]);
  const targetInst = targetMeta.data?.[instrumentId]?.instrument;
  const targetTz = tzForInstrument(targetInst);
  const targetTick = targetInst?.tickSize ?? 0.01;
  const targetQuote = useMarket((s) => s.quotes[instrumentId]);

  const alertsKey = ["alerts"];
  const eventsKey = ["alertEvents"];
  const alertsQ = useQuery<Alert[]>({ queryKey: alertsKey, queryFn: () => apiGet<Alert[]>("/api/v1/alerts"), refetchInterval: 10_000, enabled: open });
  const eventsQ = useQuery<AlertEvent[]>({ queryKey: eventsKey, queryFn: () => apiGet<AlertEvent[]>("/api/v1/alerts/events?limit=100"), refetchInterval: 10_000, enabled: open });

  // When focused symbol changes, point the create form at it (ticket/alert scope follows focus).
  const [lastFocus, setLastFocus] = useState(focused);
  if (focused !== lastFocus) {
    setLastFocus(focused);
    setInstrumentId(focused);
  }

  const changeKind = (k: AlertKind) => {
    setKind(k);
    setFormError(null);
    const q = targetQuote ?? liveQuote;
    setParams(defaultParams(k, targetQuote?.last ?? (instrumentId === focused ? liveQuote?.last : null) ?? q?.last ?? null));
  };

  const changeInstrument = (id: string) => {
    setInstrumentId(id);
    setFormError(null);
    setParams(defaultParams(kind, null));
  };

  const submit = async () => {
    setFormError(null);
    const num = (key: string, fallback?: number): number | null => {
      const raw = params[key];
      if (raw == null || raw === "") return fallback ?? null;
      const n = Number(raw);
      return Number.isFinite(n) ? n : null;
    };
    let built: AlertParams = {};
    if (kind === "price_cross") {
      const level = num("level");
      if (level == null || level <= 0) return setFormError("Enter a positive price level");
      built = { level, direction: params.direction ?? "either" };
    } else if (kind === "pct_move") {
      const thresholdPct = num("thresholdPct");
      if (thresholdPct == null || thresholdPct <= 0) return setFormError("Enter a positive % threshold");
      built = { thresholdPct };
    } else if (kind === "vwap_cross") {
      built = { direction: params.direction ?? "either" };
    } else if (kind === "rsi") {
      const threshold = num("threshold");
      if (threshold == null || threshold <= 0 || threshold >= 100) return setFormError("RSI threshold must be between 0 and 100");
      built = { period: 14, operator: params.operator ?? "above", threshold };
    } else if (kind === "macd_cross") {
      built = { direction: params.direction ?? "bullish" };
    } else if (kind === "volume_spike") {
      const multiple = num("multiple");
      if (multiple == null || multiple <= 0) return setFormError("Enter a positive multiple");
      built = { multiple, period: 20 };
    } else if (kind === "forecast_prob") {
      const thresholdPct = num("threshold");
      if (thresholdPct == null || thresholdPct < 0 || thresholdPct > 100) return setFormError("Probability threshold must be between 0 and 100 (%)");
      built = { interval: params.interval ?? "1m", horizonMinutes: Number(params.horizonMinutes ?? 5), operator: params.operator ?? "gte", threshold: thresholdPct / 100 };
    }
    const cooldown = Number(cooldownSec);
    if (!Number.isFinite(cooldown) || cooldown < 0) return setFormError("Cooldown must be a non-negative number of seconds");
    setSaving(true);
    try {
      const body: AlertCreate = { instrumentId, kind, params: built, oneShot, cooldownSec: Math.round(cooldown) };
      const created = await apiSend<Alert>("POST", "/api/v1/alerts", body);
      pushToast({ kind: "success", title: "Alert created", message: created.ruleText });
      await Promise.all([qc.invalidateQueries({ queryKey: alertsKey }), qc.invalidateQueries({ queryKey: eventsKey })]);
    } catch (e) {
      setFormError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  const togglePause = async (a: Alert) => {
    try {
      await apiSend("PATCH", `/api/v1/alerts/${a.id}`, { status: a.status === "paused" ? "active" : "paused" });
      await qc.invalidateQueries({ queryKey: alertsKey });
    } catch (e) {
      pushToast({ kind: "error", title: "Alert update failed", message: errorMessage(e) });
    }
  };

  const remove = async (a: Alert) => {
    try {
      await apiSend("DELETE", `/api/v1/alerts/${a.id}`);
      await Promise.all([qc.invalidateQueries({ queryKey: alertsKey }), qc.invalidateQueries({ queryKey: eventsKey })]);
    } catch (e) {
      pushToast({ kind: "error", title: "Delete failed", message: errorMessage(e) });
    }
  };

  const requestNotifications = async () => {
    if (typeof Notification === "undefined") return;
    try {
      const p = await Notification.requestPermission();
      setNotifPermission(p);
    } catch {
      // ignore
    }
  };

  const resetUnread = () => setUnreadAlerts(0);
  const mergedEvents = useMemo(() => {
    const byId = new Map<string, AlertEvent>();
    for (const e of eventsQ.data ?? []) byId.set(e.id, e);
    for (const e of alertEvents) byId.set(e.id, e);
    return [...byId.values()].sort((a, b) => b.triggeredAt - a.triggeredAt).slice(0, 100);
  }, [eventsQ.data, alertEvents]);

  if (!open) return null;

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/30" onClick={() => setOpen(false)} aria-hidden="true" />
      <aside className="fixed right-0 top-0 z-40 flex h-full w-full max-w-md flex-col border-l border-border bg-surface shadow-2xl fade-in" role="dialog" aria-modal="true" aria-label="Alerts" data-testid="alerts-drawer">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <BellRing size={16} className="text-warning" />
            <h2 className="text-sm font-semibold text-text">Alerts</h2>
            <Badge tone="muted">server-evaluated</Badge>
          </div>
          <div className="flex items-center gap-1">
            <Button size="sm" variant="ghost" onClick={resetUnread} title="Mark alert events as read">
              Mark read
            </Button>
            <IconButton label="Close alerts" onClick={() => setOpen(false)} data-testid="alerts-close">
              <X size={16} />
            </IconButton>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-raised/30 px-2.5 py-2 text-[11px]">
            <span className="text-muted">
              {notifPermission === "granted"
                ? "Browser notifications enabled."
                : notifPermission === "denied"
                  ? "Browser notifications denied by browser — in-app alerts still work."
                  : notifPermission === "unsupported"
                    ? "Browser notifications unsupported — in-app alerts still work."
                    : "Optional browser notifications (in-app alerts always fire)."}
            </span>
            {notifPermission === "default" && (
              <Button size="sm" variant="ghost" onClick={() => void requestNotifications()}>
                Enable
              </Button>
            )}
          </div>

          <section className="mb-4 rounded-md border border-border bg-bg/40 p-3">
            <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">Create alert</h3>
            <div className="grid gap-2">
              <div className="grid grid-cols-2 gap-2">
                <Field label="Instrument">
                  <select value={instrumentId} onChange={(e) => changeInstrument(e.target.value)} className={inputClass} data-testid="alert-instrument">
                    {optionIds.map((id) => (
                      <option key={id} value={id}>
                        {watchMeta.data?.[id]?.instrument.symbol ?? id.split(":")[1] ?? id}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Alert type">
                  <select value={kind} onChange={(e) => changeKind(e.target.value as AlertKind)} className={inputClass} data-testid="alert-kind">
                    {(Object.keys(KIND_LABELS) as AlertKind[]).map((k) => (
                      <option key={k} value={k}>
                        {KIND_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>

              {kind === "price_cross" && (
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Price level" hint={targetQuote ? `Last ${fmtPrice(targetQuote.last, targetTick)}` : "Fresh quote pending"}>
                    <input type="number" step="any" value={params.level ?? ""} onChange={(e) => setParams({ ...params, level: e.target.value })} className={inputClass} data-testid="alert-param-level" />
                  </Field>
                  <Field label="Direction">
                    <select value={params.direction ?? "either"} onChange={(e) => setParams({ ...params, direction: e.target.value })} className={inputClass} data-testid="alert-param-direction">
                      <option value="either">Either direction</option>
                      <option value="above">Crosses above</option>
                      <option value="below">Crosses below</option>
                    </select>
                  </Field>
                </div>
              )}
              {kind === "pct_move" && (
                <Field label="Absolute % change threshold vs prior close" hint="Fires while fresh data is live and |changePct| ≥ threshold.">
                  <input type="number" step="any" value={params.thresholdPct ?? "1"} onChange={(e) => setParams({ ...params, thresholdPct: e.target.value })} className={inputClass} data-testid="alert-param-thresholdPct" />
                </Field>
              )}
              {kind === "vwap_cross" && (
                <Field label="Direction">
                  <select value={params.direction ?? "either"} onChange={(e) => setParams({ ...params, direction: e.target.value })} className={inputClass}>
                    <option value="either">Either direction</option>
                    <option value="above">Close crosses above VWAP</option>
                    <option value="below">Close crosses below VWAP</option>
                  </select>
                </Field>
              )}
              {kind === "rsi" && (
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Condition">
                    <select value={params.operator ?? "above"} onChange={(e) => setParams({ ...params, operator: e.target.value })} className={inputClass}>
                      {Object.entries(OPERATOR_LABELS).filter(([k]) => ["above", "below", "cross_above", "cross_below"].includes(k)).map(([k, v]) => (
                        <option key={k} value={k}>
                          RSI {v}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Level (0–100)">
                    <input type="number" step="any" value={params.threshold ?? "70"} onChange={(e) => setParams({ ...params, threshold: e.target.value })} className={inputClass} data-testid="alert-param-threshold" />
                  </Field>
                </div>
              )}
              {kind === "macd_cross" && (
                <Field label="Cross direction" hint="MACD(12,26,9) evaluated at 1m bar close.">
                  <select value={params.direction ?? "bullish"} onChange={(e) => setParams({ ...params, direction: e.target.value })} className={inputClass}>
                    <option value="bullish">Bullish — MACD crosses above signal</option>
                    <option value="bearish">Bearish — MACD crosses below signal</option>
                  </select>
                </Field>
              )}
              {kind === "volume_spike" && (
                <Field label="Volume multiple of 20-bar average" hint="Bar volume ≥ multiple × 20-bar average (1m bar close).">
                  <input type="number" step="any" value={params.multiple ?? "2"} onChange={(e) => setParams({ ...params, multiple: e.target.value })} className={inputClass} data-testid="alert-param-multiple" />
                </Field>
              )}
              {kind === "forecast_prob" && (
                <div className="grid grid-cols-2 gap-2">
                  <Field label="Chart interval">
                    <select
                      value={params.interval ?? "1m"}
                      onChange={(e) => {
                        const interval = e.target.value;
                        const horizons = interval === "5m" ? ["15", "30", "60"] : ["5", "15", "30"];
                        setParams({ ...params, interval, horizonMinutes: horizons[0]! });
                      }}
                      className={inputClass}
                    >
                      <option value="1m">1m</option>
                      <option value="5m">5m</option>
                    </select>
                  </Field>
                  <Field label="Horizon">
                    <select value={params.horizonMinutes ?? "5"} onChange={(e) => setParams({ ...params, horizonMinutes: e.target.value })} className={inputClass}>
                      {(params.interval === "5m" ? ["15", "30", "60"] : ["5", "15", "30"]).map((h) => (
                        <option key={h} value={h}>
                          {h} min
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Condition" hint="Requires forecast status = ok (never abstain).">
                    <select value={params.operator ?? "gte"} onChange={(e) => setParams({ ...params, operator: e.target.value })} className={inputClass}>
                      <option value="gte">P(up) ≥ threshold</option>
                      <option value="lte">P(up) ≤ threshold</option>
                    </select>
                  </Field>
                  <Field label="Probability threshold (%)">
                    <input type="number" step="any" value={params.threshold ?? "60"} onChange={(e) => setParams({ ...params, threshold: e.target.value })} className={inputClass} data-testid="alert-param-prob" />
                  </Field>
                </div>
              )}

              <div className="grid grid-cols-2 items-end gap-2">
                <label className="flex items-center gap-2 text-xs text-text">
                  <input type="checkbox" checked={oneShot} onChange={(e) => setOneShot(e.target.checked)} className="h-3.5 w-3.5 accent-[#4C8DFF]" />
                  One-shot (disable after first trigger)
                </label>
                <Field label="Cooldown (seconds)">
                  <input type="number" min="0" value={cooldownSec} onChange={(e) => setCooldownSec(e.target.value)} className={inputClass} disabled={oneShot} />
                </Field>
              </div>
              {formError && (
                <div className="rounded border border-down/40 bg-down/10 px-2 py-1.5 text-[11px] text-down" role="alert" data-testid="alert-form-error">
                  {formError}
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] text-muted">
                  Evaluated server-side on fresh data only · demo allowed when session open · replay never triggers live alerts
                </span>
                <Button size="sm" variant="primary" onClick={() => void submit()} disabled={saving} data-testid="alert-create">
                  {saving ? "Creating…" : "Create alert"}
                </Button>
              </div>
            </div>
          </section>

          <section className="mb-4">
            <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">Alerts ({alertsQ.data?.length ?? 0})</h3>
            {alertsQ.isLoading && !alertsQ.data ? (
              <div className="flex items-center gap-2 text-xs text-muted">
                <Spinner /> Loading alerts…
              </div>
            ) : (alertsQ.data ?? []).length === 0 ? (
              <EmptyState title="No alerts yet">Create a price, % move, VWAP, RSI, MACD, volume, or forecast-probability alert above. Alerts are observations, not orders.</EmptyState>
            ) : (
              <div className="flex flex-col gap-1.5">
                {(alertsQ.data ?? []).map((a) => {
                  const sym = a.instrumentId.split(":")[1] ?? a.instrumentId;
                  return (
                    <div key={a.id} className="rounded border border-border bg-bg/40 px-2.5 py-2" data-testid={`alert-row-${a.id}`}>
                      <div className="flex items-center gap-2">
                        <span className="mono text-[11px] font-semibold text-text">{sym}</span>
                        <Badge tone={statusTone(a.status)}>{a.status}</Badge>
                        <span className="ml-auto text-[10px] text-muted">
                          {a.oneShot ? "one-shot" : `repeat · cooldown ${a.cooldownSec}s`}
                        </span>
                        <IconButton label={a.status === "paused" ? "Resume alert" : "Pause alert"} onClick={() => void togglePause(a)} disabled={a.status === "triggered"} className="h-6 w-6">
                          {a.status === "paused" ? <Play size={12} /> : <Pause size={12} />}
                        </IconButton>
                        <IconButton label="Delete alert" onClick={() => void remove(a)} className="h-6 w-6 hover:text-down">
                          <Trash size={12} />
                        </IconButton>
                      </div>
                      <div className="mt-0.5 text-xs text-text/90">{a.ruleText}</div>
                      <div className="mt-0.5 text-[10px] text-muted">
                        created {fmtTime(a.createdAt, focusedTz, true)} · {a.triggeredAt ? `triggered ${fmtTime(a.triggeredAt, focusedTz, true)}` : "not triggered"} · id {a.id.slice(0, 8)}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section>
            <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">Trigger log ({mergedEvents.length})</h3>
            {mergedEvents.length === 0 ? (
              <EmptyState title="No triggers yet">Triggered alerts appear here with trigger price, time, and context, and persist across reloads. Missed crossings while the server is offline are not fired retroactively.</EmptyState>
            ) : (
              <div className="flex flex-col gap-1.5">
                {mergedEvents.map((e) => {
                  const sym = e.instrumentId.split(":")[1] ?? e.instrumentId;
                  return (
                    <div key={e.id} className="rounded border border-warning/25 bg-warning/5 px-2.5 py-2" data-testid="alert-event-row">
                      <div className="flex items-center gap-2 text-[11px]">
                        <span className="mono font-semibold text-warning">{sym}</span>
                        <Badge tone="warning">{e.kind}</Badge>
                        <span className="ml-auto mono text-[10px] text-muted">{fmtTime(e.triggeredAt, focusedTz, true)}</span>
                      </div>
                      <div className="mt-0.5 text-xs text-text/90">{e.message}</div>
                      <details className="mt-1 text-[10px] text-muted">
                        <summary className="cursor-pointer hover:text-text">Trigger context</summary>
                        <pre className="mt-1 overflow-x-auto rounded bg-bg/70 p-1.5 font-mono text-[10px]">{JSON.stringify(e.context, null, 2)}</pre>
                      </details>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </aside>
    </>
  );
}
