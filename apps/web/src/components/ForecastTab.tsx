import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, FlaskConical } from "lucide-react";
import type { AppStatus, Forecast, ForecastBundle, Instrument } from "@livetrader/contracts";
import { buildReadCopyText, biasFor, formatTimeWithZone } from "@livetrader/forecast-narrative";
import { apiGet, errorMessage } from "../lib/api";
import { cn, fmtPct, fmtPrice, fmtSignedPrice, fmtSignedPriceMove, priceDigits, tzForInstrument, tzLabelShort } from "../lib/format";
import { useNow } from "../lib/hooks";
import { useWorkspace } from "../state/workspace";
import { Badge, Button, EmptyState, Spinner } from "./ui";
import { useInstrument } from "./TopBar";

export function abstainMessage(f: Forecast): string {
  const h = f.horizonMinutes;
  switch (f.reason) {
    case "market_closed":
      return "Market closed — forecasts resume after the open once the first 1m bar finalizes.";
    case "outside_rth":
      return "Outside regular trading hours — forecasts resume after the open.";
    case "horizon_crosses_close":
      return `No estimate: a ${h}m horizon would cross today's regular close.`;
    case "stale_data":
      return "Data stale — no new estimate until fresh data resumes.";
    case "stale_anchor":
      return "No estimate: the anchor bar is not finalized.";
    case "liquidity":
      return "No estimate: unusually low liquidity.";
    case "disabled":
      return "Forecasts are disabled in configuration.";
    case "insufficient_data":
      return f.sampleSize != null && f.sampleSize > 0 ? `Insufficient history — needs ${f.sampleSize} more bar${f.sampleSize === 1 ? "" : "s"}.` : "Insufficient history — warming up.";
    default:
      return f.reason ? `No estimate: ${f.reason.replace(/_/g, " ")}.` : "No current estimate.";
  }
}

function shortBias(prob: number): string {
  const b = biasFor(prob);
  if (b.coinFlip) return "near a coin flip";
  return b.label.replace("no clear directional edge", "no clear edge");
}

function forecastQuote(forecast: Forecast, inst: Instrument | undefined, tz: string): string {
  const tick = inst?.tickSize ?? 0.01;
  if (forecast.status !== "ok" || forecast.anchorPrice == null || forecast.quantiles == null || forecast.directionProbUp == null) {
    return "";
  }
  const q = forecast.quantiles;
  const low = forecast.anchorPrice * (1 + q.p10);
  const high = forecast.anchorPrice * (1 + q.p90);
  return `${forecast.horizonMinutes}m ${Math.round(forecast.directionProbUp * 100)}% up, 80% range ${fmtPct(q.p10 * 100)} to ${fmtPct(q.p90 * 100)} (${fmtPrice(low, tick)}–${fmtPrice(high, tick)})`;
}

export function useForecastBundle(instrumentId: string, interval: "1m" | "5m", enabled = true) {
  return useQuery<ForecastBundle>({
    queryKey: ["forecast", instrumentId, interval],
    queryFn: () => apiGet<ForecastBundle>(`/api/v1/forecast/${encodeURIComponent(instrumentId)}?interval=${interval}`),
    enabled,
    refetchInterval: 15_000,
    staleTime: 3000,
  });
}

export function ForecastTab() {
  const focused = useWorkspace((s) => s.focusedInstrumentId);
  const interval = useWorkspace((s) => s.interval);
  const layout = useWorkspace((s) => s.layout);
  const setLayout = useWorkspace((s) => s.setLayout);
  const setModelCardOpen = useWorkspace((s) => s.setModelCardOpen);
  const pushToast = useWorkspace((s) => s.pushToast);
  const instrumentQ = useInstrument(focused);
  const inst = instrumentQ.data?.instrument;
  const tz = tzForInstrument(inst);
  const tzLab = tzLabelShort(inst);
  const tick = inst?.tickSize ?? 0.01;
  const forecastEnabled = interval === "1m" || interval === "5m";
  const bundleQ = useForecastBundle(focused, forecastEnabled ? (interval as "1m" | "5m") : "1m", forecastEnabled);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [copied, setCopied] = useState(false);
  const now = useNow(1000);

  const bundle = bundleQ.data;
  const forecasts = useMemo(() => (bundle ? [...bundle.forecasts].sort((a, b) => a.horizonMinutes - b.horizonMinutes) : []), [bundle]);
  const nearestOk = forecasts.find((f) => f.status === "ok");
  const activeHorizon = expanded ?? nearestOk?.horizonMinutes ?? forecasts[0]?.horizonMinutes ?? null;
  const updating = Boolean(bundle && bundle.nextUpdateAt != null && now > bundle.nextUpdateAt + 1500 && !bundle.stale && (bundle.session.phase === "open" || bundle.session.phase === "24/7"));
  const stale = Boolean(bundle?.stale || bundle?.session.stale);

  const copyRead = async () => {
    if (!bundle) return;
    const text = buildReadCopyText(
      {
        timezone: tz,
        freshness: bundle.session.phase === "24/7" ? "live" : (instrumentQ.data?.entitlement.freshness ?? "live"),
        phase: bundle.session.phase,
        stale: Boolean(bundle.stale || bundle.session.stale),
        staleSince: bundle.session.staleSince ?? null,
        forecasts: bundle.forecasts,
        lastValid: bundle.lastValid,
        nextUpdateAt: bundle.nextUpdateAt,
      },
      bundle.read,
    );
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      pushToast({ kind: "warning", title: "Clipboard unavailable", message: "Select the READ text and copy manually." });
    }
  };

  if (!forecastEnabled) {
    return (
      <div className="flex flex-col gap-3 p-4" data-testid="forecast-unavailable">
        <div className="flex items-center gap-2">
          <FlaskConical size={16} className="text-forecast" />
          <h2 className="text-sm font-semibold text-text">Forecast</h2>
          <Badge tone="forecast">Experimental</Badge>
        </div>
        <EmptyState title="Forecasts are available on 1m and 5m charts.">
          Switch the chart timeframe to 1m or 5m to see probabilistic short-horizon estimates. All indicators still work on {interval}.
        </EmptyState>
      </div>
    );
  }

  if (bundleQ.isLoading) {
    return (
      <div className="flex flex-col gap-3 p-4">
        <div className="flex items-center gap-2 text-xs text-muted">
          <Spinner /> Loading forecast state…
        </div>
        <div className="h-32 animate-pulse rounded border border-border bg-raised/40 shimmer" />
        <div className="h-20 animate-pulse rounded border border-border bg-raised/40 shimmer" />
      </div>
    );
  }

  if (bundleQ.isError || !bundle) {
    return (
      <div className="p-4">
        <EmptyState title="Forecast unavailable">
          <div className="mt-1">{errorMessage(bundleQ.error)}</div>
          <Button size="sm" className="mt-3" onClick={() => void bundleQ.refetch()}>
            Retry
          </Button>
        </EmptyState>
      </div>
    );
  }

  return (
    <div className={cn("flex flex-col gap-3 p-4", stale && "opacity-90")} data-testid="forecast-tab">
      <div>
        <div className="flex items-center gap-2">
          <FlaskConical size={16} className="text-forecast" />
          <h2 className="text-sm font-semibold text-text">Forecast</h2>
          <Badge tone="forecast">Experimental</Badge>
        </div>
        <p className="mt-0.5 text-[11px] text-muted">Model estimates from finalized bars. Not a recommendation.</p>
      </div>

      {stale && (
        <div className="rounded border border-warning/40 bg-warning/10 px-3 py-2 text-[11px] text-warning" role="status" data-testid="forecast-stale-note">
          Data stale since {bundle.session.staleSince ? formatTimeWithZone(bundle.session.staleSince, tz, true) : "last update"} — showing the last forecast from{" "}
          {bundle.lastValid[0] ? formatTimeWithZone(bundle.lastValid[0].asOf, tz, true) : "earlier"}. Treat as outdated.
        </div>
      )}
      {updating && (
        <div className="rounded border border-info/30 bg-info/10 px-3 py-1.5 text-[11px] text-info" role="status">
          <span className="mr-1 inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-info align-middle" aria-hidden="true" />
          Updating after bar close…
        </div>
      )}

      <div className="flex flex-col gap-2">
        {forecasts.map((f) => {
          const isOpen = f.horizonMinutes === activeHorizon;
          if (f.status !== "ok" || f.anchorPrice == null || f.quantiles == null || f.directionProbUp == null) {
            return (
              <div key={f.horizonMinutes} className="rounded-md border border-border bg-raised/35 px-3 py-2" data-testid={`forecast-card-${f.horizonMinutes}m`}>
                <div className="flex items-center justify-between">
                  <span className="mono text-[11px] font-semibold text-muted">{f.horizonMinutes} MIN</span>
                  <Badge tone="muted">abstain</Badge>
                </div>
                <p className="mt-1 text-xs text-text">{abstainMessage(f)}</p>
                <p className="mt-0.5 text-[10px] text-muted">
                  {f.status === "insufficient_data" ? "insufficient_data" : f.reason ? `${f.status} (${f.reason})` : f.status} · model {f.modelVersion}
                </p>
              </div>
            );
          }
          const q = f.quantiles;
          const bias = biasFor(f.directionProbUp);
          const probPct = Math.round(f.directionProbUp * 100);
          const lowPrice = f.anchorPrice * (1 + q.p10);
          const highPrice = f.anchorPrice * (1 + q.p90);
          const medianMove = f.anchorPrice * q.p50;
          const meanReturn = f.expectedReturnBps != null ? f.expectedReturnBps / 10_000 : null;
          const countdownMs = bundle.nextUpdateAt != null ? bundle.nextUpdateAt - now : null;
          if (!isOpen) {
            return (
              <button
                key={f.horizonMinutes}
                type="button"
                onClick={() => setExpanded(f.horizonMinutes)}
                className="flex w-full items-center justify-between gap-2 rounded-md border border-border bg-raised/35 px-3 py-2 text-left hover:border-border-strong"
                data-testid={`forecast-card-${f.horizonMinutes}m`}
                aria-expanded={false}
              >
                <span className="mono text-[11px] font-semibold text-muted">{f.horizonMinutes} MIN</span>
                <span className="mono text-xs text-text">
                  {probPct}% ↑ · {shortBias(f.directionProbUp)}
                </span>
                <span className="mono hidden text-[11px] text-muted sm:inline">
                  median {fmtPct(q.p50 * 100)} · 80% {fmtPct(q.p10 * 100)}…{fmtPct(q.p90 * 100)}
                </span>
              </button>
            );
          }
          return (
            <article key={f.horizonMinutes} className={cn("rounded-md border bg-raised/45 p-3", updating ? "border-accent/40" : "border-border")} data-testid={`forecast-card-${f.horizonMinutes}m`} aria-label={`${f.horizonMinutes} minute forecast`}>
              <div className="flex items-start justify-between gap-2">
                <button type="button" className="mono text-[11px] font-semibold text-muted hover:text-text" onClick={() => setExpanded(isOpen ? -1 : f.horizonMinutes)} aria-expanded={isOpen}>
                  {f.horizonMinutes} MIN
                </button>
                <div className="text-right text-[10px] leading-tight text-muted">
                  {bundle.nextUpdateAt != null ? (
                    <>
                      <div>
                        updates at <span className="mono">{formatTimeWithZone(bundle.nextUpdateAt, tz, true)}</span>
                      </div>
                      <div className="mono">{countdownMs != null && countdownMs > 0 ? `in ${Math.floor(countdownMs / 60000)}:${String(Math.floor((countdownMs % 60000) / 1000)).padStart(2, "0")}` : "at bar close"}</div>
                    </>
                  ) : (
                    <span>next update at bar close</span>
                  )}
                </div>
              </div>

              <div className="mt-1.5 flex items-baseline gap-2">
                <span className="mono text-2xl font-semibold leading-none text-text" data-testid={`forecast-prob-${f.horizonMinutes}m`}>
                  {probPct}% {bias.direction >= 0 ? "↑" : "↓"}
                </span>
                <span className="text-xs font-medium text-text">{bias.coinFlip ? "near a coin flip" : bias.label}</span>
              </div>
              <p className="mt-0.5 text-[11px] text-muted">
                P(close above <span className="mono text-text/90">{fmtPrice(f.anchorPrice, tick)}</span> in {f.horizonMinutes} min)
              </p>

              <div className="relative mt-2 h-1.5 w-full rounded-full bg-bg" role="img" aria-label={`Probability up ${probPct}% vs 50% mark`}>
                <div className="h-full rounded-full bg-accent/80" style={{ width: `${Math.max(0, Math.min(100, f.directionProbUp * 100))}%` }} />
                <div className="absolute -top-1 h-3.5 w-0.5 bg-text/70" style={{ left: "50%" }} title="50% mark" />
              </div>
              <div className="mt-0.5 flex justify-between text-[10px] text-muted">
                <span>0%</span>
                <span>50% mark</span>
                <span>100%</span>
              </div>

              <div className="mt-2 grid gap-1 text-[11px]">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-muted">Median</span>
                  <span className="mono font-medium text-text" data-testid={`forecast-median-${f.horizonMinutes}m`}>
                    {fmtPct(q.p50 * 100)} ({fmtSignedPriceMove(medianMove, tick)})
                  </span>
                  <span className="text-muted">
                    · Mean <span className="mono text-text/90">{meanReturn != null ? fmtPct(meanReturn * 100) : "—"}</span>
                  </span>
                </div>
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-muted">80% range</span>
                  <span className="mono font-medium text-text" data-testid={`forecast-range-${f.horizonMinutes}m`}>
                    {fmtPct(q.p10 * 100)} … {fmtPct(q.p90 * 100)}
                  </span>
                </div>
                <div className="text-muted">
                  Price path <span className="mono text-text/90">{fmtPrice(f.anchorPrice, tick)} → {fmtPrice(lowPrice, tick)} … {fmtPrice(highPrice, tick)}</span>
                </div>
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-muted">
                <span className="mono">{f.modelVersion}</span>
                <span>· as of {formatTimeWithZone(f.asOf, tz, true)}</span>
                {f.trainingCutoff != null && <span>· training cutoff {formatTimeWithZone(f.trainingCutoff, tz, true)}</span>}
                {f.sampleSize != null && <span>· n={f.sampleSize}</span>}
                {f.fallback && <Badge tone="warning">fallback to baseline</Badge>}
              </div>

              <details className="mt-2 rounded border border-border/70 bg-bg/50 px-2 py-1.5 text-[11px]">
                <summary className="cursor-pointer select-none font-medium text-muted hover:text-text">Why this estimate?</summary>
                <p className="mt-1.5 text-muted">
                  {f.modelKey === "baseline_drift_vol"
                    ? `Transparent baseline: smoothed trailing up-rate for ${f.horizonMinutes}-minute direction (${Math.round(f.directionProbUp * 100)}% from the last ${f.sampleSize ?? "—"} causal ${f.interval} returns, Laplace +1/+2 smoothing) and empirical trailing ${f.horizonMinutes}-minute return quantiles for p10/p50/p90. No machine-learning model is used; no feature attributions are invented.`
                    : `Model ${f.modelKey} ${f.modelVersion}; estimates are produced from finalized bars at or before the as-of time.`}
                </p>
              </details>
            </article>
          );
        })}
      </div>

      {forecasts.length > 0 && forecasts.every((f) => f.status !== "ok") && (
        <div className="rounded border border-border bg-bg/60 px-3 py-2 text-[11px] text-muted" data-testid="forecast-abstain-summary">
          {bundle.session.phase === "closed"
            ? "Market closed — forecasts resume after the open once the first 1m bar finalizes. Crypto forecasts continue 24/7."
            : "No valid estimate is available right now. No placeholder numbers or cone are shown."}
        </div>
      )}

      <section className="rounded-md border border-border bg-bg/60 p-3" aria-label="Read narrative" aria-live="polite" data-testid="read-block">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-muted">Read · computed from the numbers above</div>
          <Button size="sm" variant="ghost" onClick={() => void copyRead()} title="Copy READ with as-of time, model version, and disclaimer" data-testid="copy-read">
            {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? "Copied" : "Copy"}
          </Button>
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-text" data-testid="read-text">
          {bundle.read}
        </p>
        <div className="mt-1 text-[10px] text-muted">Deterministic, computed from structured forecast and indicator values. Not LLM-generated.</div>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-raised/30 px-3 py-2">
        <label className="flex cursor-pointer items-center gap-2 text-xs text-text">
          <input
            type="checkbox"
            className="h-3.5 w-3.5 accent-[#4C8DFF]"
            checked={layout.showForecastCone}
            onChange={(e) => setLayout({ showForecastCone: e.target.checked })}
            data-testid="show-forecast-checkbox"
          />
          Show forecast on chart <span className="text-[10px] text-muted">(furthest valid horizon; F)</span>
        </label>
        <Button size="sm" variant="secondary" onClick={() => setModelCardOpen(true)} data-testid="open-model-card">
          Track record & model card
        </Button>
      </div>

      <p className="text-[10px] leading-relaxed text-muted">
        Probabilistic estimate for education/research. Markets are uncertain; forecasts can be wrong. Not investment advice. Past or simulated results do not predict future results.
      </p>
    </div>
  );
}
