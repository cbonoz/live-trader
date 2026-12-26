import { INTERVAL_MS } from "@livetrader/contracts";
import type { AssetClass, Bar, Forecast, ForecastHorizon, ForecastStatus, MarketPhase } from "@livetrader/contracts";
import { dateKeyInTz, horizonCrossesClose } from "../calendar/marketCalendar";
import { quantile } from "@livetrader/indicators";

export const BASELINE_MODEL_KEY = "baseline_drift_vol";
export const BASELINE_MODEL_VERSION = "baseline_drift_vol.v1";
export const BASELINE_DESCRIPTION =
  "Transparent baseline: smoothed trailing up-rate for direction and empirical trailing h-minute return quantiles (p10/p50/p90) over a causal rolling window. No ML.";

export interface BaselineContext {
  assetClass: AssetClass;
  interval: "1m" | "5m";
  timezone: string;
  /** Session phase at generation time (for equity forecasts only "open" is valid). */
  phase: MarketPhase;
  dataStale?: boolean;
  enabled?: boolean;
  /** Max trailing return samples to use. */
  window?: number;
  /** Minimum samples required before emitting ok. */
  minSamples?: number;
  modelVersion?: string;
}

export interface BaselineInput {
  instrumentId: string;
  horizonMinutes: ForecastHorizon;
  /** Close time (UTC ms) of the last finalized anchor bar. Forecasts only use bars closing at or before this. */
  asOf: number;
  /** Finalized bars for the forecast interval (1m or 5m), any order, may include rows after asOf (ignored). */
  bars: Bar[];
  ctx: BaselineContext;
}

export function forecastId(instrumentId: string, interval: string, asOf: number, horizonMinutes: number, modelVersion: string): string {
  return `${instrumentId}|${interval}|${asOf}|${horizonMinutes}|${modelVersion}`;
}

function abstain(
  input: BaselineInput,
  status: ForecastStatus,
  reason: string,
  modelVersion: string,
  opts?: { sampleSize?: number | null; anchorPrice?: number | null },
): Forecast {
  return {
    id: forecastId(input.instrumentId, input.ctx.interval, input.asOf, input.horizonMinutes, modelVersion),
    instrumentId: input.instrumentId,
    interval: input.ctx.interval,
    asOf: input.asOf,
    horizonMinutes: input.horizonMinutes,
    modelKey: BASELINE_MODEL_KEY,
    modelVersion,
    status,
    reason,
    anchorPrice: opts?.anchorPrice ?? null,
    directionProbUp: null,
    expectedReturnBps: null,
    quantiles: null,
    isIntrabar: false,
    trainingCutoff: null,
    sampleSize: opts?.sampleSize ?? null,
  };
}

/**
 * Baseline drift/vol forecast. Strictly causal: every input bar must have closed at or before `asOf`.
 * For equities, trailing returns never span a session boundary (intraday model only); horizons that would
 * cross today's regular close abstain.
 */
export function computeBaselineForecast(input: BaselineInput): Forecast {
  const { ctx, asOf, horizonMinutes } = input;
  const modelVersion = ctx.modelVersion ?? BASELINE_MODEL_VERSION;
  const intervalMs = INTERVAL_MS[ctx.interval];
  const enabled = ctx.enabled ?? true;
  const usable = input.bars
    .filter((b) => b.isClosed && b.interval === ctx.interval && b.t + intervalMs <= asOf && Number.isFinite(b.c) && b.c > 0)
    .sort((a, b) => a.t - b.t);
  const anchor = usable[usable.length - 1];
  const anchorPrice = anchor ? anchor.c : null;

  if (!enabled) return abstain(input, "abstain", "disabled", modelVersion);
  if (ctx.dataStale) return abstain(input, "abstain", "stale_data", modelVersion);
  if (ctx.assetClass !== "crypto_spot") {
    if (ctx.phase !== "open") return abstain(input, "abstain", "market_closed", modelVersion);
    if (horizonCrossesClose(asOf, horizonMinutes, ctx.timezone)) {
      return abstain(input, "abstain", "horizon_crosses_close", modelVersion);
    }
  }
  if (!anchor) {
    const minBars = ctx.minSamples ?? 30;
    return abstain(input, "insufficient_data", "insufficient_data", modelVersion, { sampleSize: minBars - 1 });
  }
  // Anchor must be the bar that closes at asOf (allow asOf >= anchor close; use the last closed bar at or before asOf).
  if (anchor.t + intervalMs !== asOf) {
    return abstain(input, "abstain", "stale_anchor", modelVersion, { anchorPrice });
  }

  const intervalMinutes = ctx.interval === "1m" ? 1 : 5;
  if (horizonMinutes % intervalMinutes !== 0) {
    return abstain(input, "abstain", "unsupported_horizon", modelVersion, { anchorPrice });
  }
  const k = horizonMinutes / intervalMinutes;
  const window = ctx.window ?? 500;
  const minSamples = ctx.minSamples ?? 30;

  const anchorSession = ctx.assetClass === "crypto_spot" ? dateKeyInTz(anchor.t, "UTC") : dateKeyInTz(anchor.t, ctx.timezone);
  const returns: number[] = [];
  for (let i = usable.length - 1; i >= k && returns.length < window; i--) {
    const end = usable[i]!;
    const start = usable[i - k]!;
    // Only closed bars strictly up to the anchor are in `usable`, so this cannot peek forward.
    if (ctx.assetClass !== "crypto_spot") {
      const sKey = dateKeyInTz(start.t, ctx.timezone);
      const eKey = dateKeyInTz(end.t, ctx.timezone);
      if (sKey !== eKey || eKey !== anchorSession) continue; // no overnight returns
    }
    if (start.c > 0) returns.push(end.c / start.c - 1);
  }

  if (returns.length < minSamples) {
    return abstain(input, "insufficient_data", "insufficient_data", modelVersion, { sampleSize: minSamples - returns.length });
  }
  // Liquidity sanity: trailing 20 bars must have non-zero volume somewhere.
  const recentVol = usable.slice(-20).reduce((a, b) => a + b.v, 0);
  if (recentVol <= 0) return abstain(input, "abstain", "liquidity", modelVersion, { anchorPrice });

  const n = returns.length;
  const wins = returns.filter((r) => r > 0).length;
  const pUp = (wins + 1) / (n + 2);
  const mean = returns.reduce((a, r) => a + r, 0) / n;
  const sorted = [...returns].sort((a, b) => a - b);
  let p10 = quantile(sorted, 0.1);
  let p50 = quantile(sorted, 0.5);
  let p90 = quantile(sorted, 0.9);
  // Guard monotonicity and finite values.
  if (![p10, p50, p90].every(Number.isFinite)) return abstain(input, "abstain", "non_finite_quantiles", modelVersion, { anchorPrice });
  p10 = Math.min(p10, p50, p90);
  p90 = Math.max(p10, p50, p90);
  p50 = Math.min(Math.max(p50, p10), p90);

  return {
    id: forecastId(input.instrumentId, ctx.interval, asOf, horizonMinutes, modelVersion),
    instrumentId: input.instrumentId,
    interval: ctx.interval,
    asOf,
    horizonMinutes,
    modelKey: BASELINE_MODEL_KEY,
    modelVersion,
    status: "ok",
    anchorPrice,
    directionProbUp: Math.min(1, Math.max(0, pUp)),
    expectedReturnBps: mean * 10_000,
    quantiles: { p10, p50, p90 },
    isIntrabar: false,
    trainingCutoff: asOf,
    sampleSize: n,
  };
}
