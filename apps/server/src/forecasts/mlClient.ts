import { z } from "zod";
import type { Bar, Forecast, ForecastHorizon, Interval } from "@livetrader/contracts";
import type { AppConfig } from "../config";

const MlResponseSchema = z.object({
  modelKey: z.string().min(1),
  modelVersion: z.string().min(1),
  directionProbUp: z.number().min(0).max(1),
  expectedReturnBps: z.number().finite(),
  quantiles: z.object({ p10: z.number().finite(), p50: z.number().finite(), p90: z.number().finite() }),
  trainingCutoff: z.number().int().nullable().optional(),
  sampleSize: z.number().int().nonnegative().nullable().optional(),
  featureSchemaVersion: z.string().optional(),
});

export interface MlPredictInput {
  instrumentId: string;
  assetClass: "us_equity" | "crypto_spot";
  interval: "1m" | "5m";
  horizonMinutes: ForecastHorizon;
  asOf: number;
  bars: Bar[];
}

/**
 * Optional ML sidecar call. Returns null on any failure/timeout/invalid payload so the caller can fall back to baseline.
 * The sidecar only receives finalized bars closing at or before asOf (same causal contract as the baseline).
 */
export async function predictWithMl(input: MlPredictInput, cfg: Pick<AppConfig, "mlServiceUrl" | "mlTimeoutMs">): Promise<Forecast | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(50, cfg.mlTimeoutMs));
  try {
    const bars = input.bars
      .filter((b) => b.isClosed && b.interval === input.interval && b.t + (input.interval === "1m" ? 60_000 : 300_000) <= input.asOf)
      .slice(-400)
      .map((b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }));
    const res = await fetch(`${cfg.mlServiceUrl.replace(/\/$/, "")}/predict`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        instrumentId: input.instrumentId,
        assetClass: input.assetClass,
        interval: input.interval,
        horizonMinutes: input.horizonMinutes,
        asOf: input.asOf,
        bars,
      }),
    });
    if (!res.ok) return null;
    const parsed = MlResponseSchema.safeParse(await res.json());
    if (!parsed.success) return null;
    const d = parsed.data;
    const q = d.quantiles;
    const monotone = q.p10 <= q.p50 && q.p50 <= q.p90;
    if (!monotone) return null;
    return {
      id: `${input.instrumentId}|${input.interval}|${input.asOf}|${input.horizonMinutes}|${d.modelVersion}`,
      instrumentId: input.instrumentId,
      interval: input.interval,
      asOf: input.asOf,
      horizonMinutes: input.horizonMinutes,
      modelKey: d.modelKey,
      modelVersion: d.modelVersion,
      status: "ok",
      anchorPrice: null, // filled by caller from the anchor bar close
      directionProbUp: d.directionProbUp,
      expectedReturnBps: d.expectedReturnBps,
      quantiles: q,
      isIntrabar: false,
      trainingCutoff: d.trainingCutoff ?? null,
      sampleSize: d.sampleSize ?? null,
      fallback: false,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
