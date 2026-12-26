import { describe, expect, test } from "bun:test";
import type { Forecast } from "@livetrader/contracts";
import { READ_DISCLAIMER, biasFor, generateRead, type ReadInput } from "./index";

const base = {
  instrumentId: "us_equity:SPY",
  interval: "1m" as const,
  modelKey: "baseline_drift_vol",
  modelVersion: "baseline_drift_vol.v1",
  trainingCutoff: 1_798_300_000_000,
  sampleSize: 500,
  isIntrabar: false,
  createdAt: 1_798_300_000_000,
};

function mk(horizonMinutes: 5 | 15 | 30 | 60, p: number | null, opts: Partial<Forecast> = {}): Forecast {
  if (p === null) {
    return {
      ...base,
      id: `f-${horizonMinutes}`,
      asOf: 1_798_300_000_000,
      horizonMinutes,
      status: "abstain",
      reason: "horizon_crosses_close",
      anchorPrice: null,
      directionProbUp: null,
      expectedReturnBps: null,
      quantiles: null,
      ...opts,
    };
  }
  return {
    ...base,
    id: `f-${horizonMinutes}`,
    asOf: 1_798_300_020_000,
    horizonMinutes,
    status: "ok",
    anchorPrice: 684.21,
    directionProbUp: p,
    expectedReturnBps: 10,
    quantiles: { p10: -0.0021, p50: 0.0008, p90: 0.0037 },
    ...opts,
  };
}

const technicals = {
  close: 684.21,
  vwap: 683.9,
  ema9: 684.05,
  ema21: 683.5,
  sma20: 682.8,
  sma50: 680.2,
  rsi: 58,
  macdHistogram: 0.12,
  atrPct: 0.34,
  bandwidth: 0.004,
  prevBandwidth: 0.0038,
};

const input = (over: Partial<ReadInput>): ReadInput => ({
  timezone: "America/New_York",
  freshness: "live",
  phase: "open",
  forecasts: [mk(5, 0.56), mk(15, 0.58), mk(30, 0.51)],
  technicals,
  nextUpdateAt: Date.UTC(2026, 11, 26, 15, 32, 0),
  ...over,
});

describe("deterministic READ narrative", () => {
  test("bias vocabulary bands", () => {
    expect(biasFor(0.7).label).toBe("strong upward tilt");
    expect(biasFor(0.65).label).toBe("strong upward tilt");
    expect(biasFor(0.56).label).toBe("modest upward tilt");
    expect(biasFor(0.55).label).toBe("modest upward tilt");
    expect(biasFor(0.5).label).toBe("no clear directional edge");
    expect(biasFor(0.5).coinFlip).toBe(true);
    expect(biasFor(0.47).label).toBe("no clear directional edge");
    expect(biasFor(0.46).label).toBe("no clear directional edge");
    expect(biasFor(0.45).label).toBe("modest downward tilt");
    expect(biasFor(0.44).label).toBe("modest downward tilt");
    expect(biasFor(0.36).label).toBe("modest downward tilt");
    expect(biasFor(0.35).label).toBe("strong downward tilt");
    expect(biasFor(0.34).label).toBe("strong downward tilt");
  });

  test("valid forecast: matches structured numbers, horizon agreement, technical context, next update", () => {
    const text = generateRead(input({ forecasts: [mk(5, 0.56), mk(15, 0.58), mk(30, 0.51)] }));
    expect(text).toContain("Modest upward tilt across 5–15m; 30m near a coin flip");
    expect(text).toContain("5m probability is 56% up, with an 80% range of -0.21% to +0.37% (682.77–686.74)");
    expect(text).toContain("Price is above VWAP");
    expect(text).toContain("RSI 58 is neutral");
    expect(text).toContain("MACD histogram is positive");
    expect(text).toContain("Next update at 10:32 ET (bar close).");
    expect(text.endsWith(READ_DISCLAIMER)).toBe(true);
    // deterministic
    expect(generateRead(input({ forecasts: [mk(5, 0.56), mk(15, 0.58), mk(30, 0.51)] }))).toBe(text);
  });

  test("mixed horizons and coin flip wording", () => {
    const text = generateRead(input({ forecasts: [mk(5, 0.56), mk(15, 0.5), mk(30, 0.4)] }));
    expect(text).toContain("Modest upward tilt over 5m; mixed horizon readings (15m near a coin flip, 30m modest downward tilt)");
    expect(text).toContain("5m probability is 56% up");
    const flat = generateRead(input({ forecasts: [mk(5, 0.5), mk(15, 0.5), mk(30, 0.5)] }));
    expect(flat).toContain("No clear directional edge across 5–30m");
  });

  test("some horizons abstain: names horizon and reason, never fills numbers", () => {
    const text = generateRead(input({ forecasts: [mk(5, 0.56), mk(15, 0.58), mk(30, null)], technicals: undefined }));
    expect(text).toContain("Modest upward tilt across 5–15m");
    expect(text).toContain("No estimate for 30m horizon would cross the close");
    expect(text).not.toContain("30m probability");
  });

  test("all abstain / insufficient / closed / stale / demo cases", () => {
    const closed = generateRead(input({ phase: "closed", forecasts: [mk(5, null, { reason: "market_closed" }), mk(15, null, { reason: "market_closed" })], lastValid: [mk(5, 0.55)] }));
    expect(closed).toContain("Market closed — forecasts resume after the open once the first 1m bar finalizes.");
    expect(closed).toContain("The last valid 5m estimate was 55% up with an 80% range of -0.21% to +0.37%.");
    const insuff = generateRead(input({ forecasts: [mk(5, null, { status: "insufficient_data", reason: "insufficient_data", sampleSize: 240 })] }));
    expect(insuff).toContain("No estimate yet — warming up (needs 240 more bars)");
    const abstain = generateRead(input({ forecasts: [mk(5, null, { reason: "liquidity" })] }));
    expect(abstain).toContain("No estimate: unusually low liquidity (liquidity).");
    const allAbstain = generateRead(input({ forecasts: [mk(5, null, { reason: "liquidity" })] }));
    expect(allAbstain).not.toContain("5m probability");
    const stale = generateRead(input({ stale: true, staleSince: Date.UTC(2026, 11, 26, 15, 31, 12), lastValid: [mk(5, 0.56)], forecasts: [] }));
    expect(stale).toContain("Data stale since 10:31:12 ET");
    expect(stale).toContain("last forecast from 10:31:00 ET (56% up, 5m, 80% range -0.21% to +0.37%)".replace("10:31:00", new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(new Date(1_798_300_020_000))));
    const demo = generateRead(input({ freshness: "demo", forecasts: [mk(5, 0.6)] }));
    expect(demo.startsWith("Demo data.")).toBe(true);
  });

  test("never uses prohibited certainty or advice language and stays concise", () => {
    const samples = [
      generateRead(input({ forecasts: [mk(5, 0.7), mk(15, 0.66), mk(30, 0.6)] })),
      generateRead(input({ forecasts: [mk(5, 0.3), mk(15, 0.5), mk(30, 0.6)] })),
      generateRead(input({ stale: true, staleSince: Date.UTC(2026, 11, 26, 15, 31, 12), lastValid: [mk(5, 0.56)] })),
      generateRead(input({ phase: "closed", forecasts: [mk(5, null, { reason: "market_closed" })], lastValid: [mk(5, 0.55)] })),
      generateRead(input({ freshness: "demo", forecasts: [mk(5, 0.56), mk(15, 0.58), mk(30, 0.51)] })),
    ];
    for (const s of samples) {
      expect(s).not.toMatch(/\b(will|guaranteed|strong buy|buy|sell|signal|signals|recommend|recommendation)\b/i);
      expect(s).toContain(READ_DISCLAIMER);
      expect(s.length).toBeLessThan(520);
    }
  });
});
