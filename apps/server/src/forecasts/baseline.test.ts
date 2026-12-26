import { describe, expect, test } from "bun:test";
import type { Bar } from "@livetrader/contracts";
import { zonedTimeToUtc } from "../calendar/marketCalendar";
import { computeBaselineForecast, type BaselineContext } from "./baseline";

const et = (d: string, hhmm: string) => zonedTimeToUtc(d, hhmm, "America/New_York");

function makeBars(fromTs: number, n: number, priceFn: (i: number) => number, intervalMs = 60_000, instrumentId = "us_equity:SPY"): Bar[] {
  const bars: Bar[] = [];
  for (let i = 0; i < n; i++) {
    const c = priceFn(i);
    const t = fromTs + i * intervalMs;
    bars.push({ instrumentId, interval: intervalMs === 60_000 ? "1m" : "5m", t, o: c - 0.1, h: c + 0.2, l: c - 0.2, c, v: 1000 + i, session: "regular", isClosed: true });
  }
  return bars;
}

const ctx = (over: Partial<BaselineContext> = {}): BaselineContext => ({
  assetClass: "us_equity",
  interval: "1m",
  timezone: "America/New_York",
  phase: "open",
  dataStale: false,
  enabled: true,
  ...over,
});

describe("baseline_drift_vol forecast", () => {
  const open = et("2026-12-23", "09:30");
  const bars = makeBars(open, 180, (i) => 100 + Math.sin(i / 5) * 2 + i * 0.01);

  test("produces calibrated-shape outputs from trailing returns for every horizon", () => {
    for (const h of [5, 15, 30] as const) {
      const asOf = bars[119]!.t + 60_000; // 10:29? anchor index 119 close
      const f = computeBaselineForecast({ instrumentId: "us_equity:SPY", horizonMinutes: h, asOf, bars, ctx: ctx() });
      expect(f.status).toBe("ok");
      expect(f.modelKey).toBe("baseline_drift_vol");
      expect(f.modelVersion).toBe("baseline_drift_vol.v1");
      expect(f.isIntrabar).toBe(false);
      expect(f.anchorPrice).toBe(bars[119]!.c);
      expect(f.directionProbUp).toBeGreaterThan(0);
      expect(f.directionProbUp).toBeLessThan(1);
      expect(f.sampleSize).toBe(120 - h);
      expect(f.trainingCutoff).toBe(asOf);
      expect(f.quantiles).not.toBeNull();
      expect(f.quantiles!.p10).toBeLessThanOrEqual(f.quantiles!.p50);
      expect(f.quantiles!.p50).toBeLessThanOrEqual(f.quantiles!.p90);
      expect(Number.isFinite(f.expectedReturnBps)).toBe(true);
    }
  });

  test("no lookahead: mutating or randomizing all bars after asOf leaves forecast identical", () => {
    const anchorIdx = 119;
    const asOf = bars[anchorIdx]!.t + 60_000;
    const base = computeBaselineForecast({ instrumentId: "us_equity:SPY", horizonMinutes: 15, asOf, bars, ctx: ctx() });
    const futureMutated = bars.map((b, i) => (i > anchorIdx ? { ...b, c: b.c * (1 + (i % 7) * 0.05), h: b.c * 1.2, l: b.c * 0.8, v: 999999 } : b));
    const mutated = computeBaselineForecast({ instrumentId: "us_equity:SPY", horizonMinutes: 15, asOf, bars: futureMutated, ctx: ctx() });
    expect(mutated).toEqual(base);
    // Random order of input bars yields identical output
    const shuffled = [...bars].reverse();
    expect(computeBaselineForecast({ instrumentId: "us_equity:SPY", horizonMinutes: 15, asOf, bars: shuffled, ctx: ctx() })).toEqual(base);
  });

  test("abstains when horizon would cross the regular close or market is closed", () => {
    const lateOpen = et("2026-12-23", "09:30");
    const barsLate = makeBars(lateOpen, 380, (i) => 100 + Math.sin(i / 4));
    // 15:45 ET close time + 30m horizon crosses 16:00
    const idx = Math.floor((et("2026-12-23", "15:44") - lateOpen) / 60_000);
    const asOf = barsLate[idx]!.t + 60_000;
    expect(new Date(asOf).toISOString()).toBe(new Date(et("2026-12-23", "15:45")).toISOString());
    const f = computeBaselineForecast({ instrumentId: "us_equity:SPY", horizonMinutes: 30, asOf, bars: barsLate, ctx: ctx() });
    expect(f.status).toBe("abstain");
    expect(f.reason).toBe("horizon_crosses_close");
    expect(f.directionProbUp).toBeNull();
    expect(f.quantiles).toBeNull();
    const closed = computeBaselineForecast({ instrumentId: "us_equity:SPY", horizonMinutes: 5, asOf, bars: barsLate, ctx: ctx({ phase: "closed" }) });
    expect(closed.status).toBe("abstain");
    expect(closed.reason).toBe("market_closed");
    const stale = computeBaselineForecast({ instrumentId: "us_equity:SPY", horizonMinutes: 5, asOf, bars: barsLate, ctx: ctx({ dataStale: true }) });
    expect(stale.status).toBe("abstain");
    expect(stale.reason).toBe("stale_data");
    const disabled = computeBaselineForecast({ instrumentId: "us_equity:SPY", horizonMinutes: 5, asOf, bars: barsLate, ctx: ctx({ enabled: false }) });
    expect(disabled.status).toBe("abstain");
    expect(disabled.reason).toBe("disabled");
  });

  test("equity trailing returns do not span sessions (no overnight return leakage)", () => {
    const day1Open = et("2026-12-22", "09:30");
    const day1 = makeBars(day1Open, 390, () => 100);
    const day2Open = et("2026-12-23", "09:30");
    const day2 = makeBars(day2Open, 48, (i) => 200 + i * 0.1); // overnight gap embedded in closes
    // Anchor at end of day2 bars: only same-day returns allowed (47 - k + ... samples)
    const barsAll = [...day1, ...day2];
    const anchor = day2[day2.length - 1]!;
    const f = computeBaselineForecast({ instrumentId: "us_equity:SPY", horizonMinutes: 5, asOf: anchor.t + 60_000, bars: barsAll, ctx: ctx() });
    expect(f.status).toBe("ok");
    expect(f.sampleSize).toBe(48 - 5);
    // Added day1 bars would otherwise inflate sampleSize; verify they were excluded
    expect(f.sampleSize).toBeLessThan(43 + 5);
  });

  test("insufficient history reports insufficient_data and needed bars (no fake numbers)", () => {
    const short = bars.slice(0, 20);
    const asOf = short[19]!.t + 60_000;
    const f = computeBaselineForecast({ instrumentId: "us_equity:SPY", horizonMinutes: 5, asOf, bars: short, ctx: ctx() });
    expect(f.status).toBe("insufficient_data");
    expect(f.reason).toBe("insufficient_data");
    expect(f.sampleSize).toBeGreaterThan(0);
    expect(f.quantiles).toBeNull();
  });

  test("crypto forecasts ignore equity market hours and can run 24/7", () => {
    const start = Date.UTC(2026, 11, 26, 13, 0);
    const btc = makeBars(start, 120, (i) => 49000 + Math.sin(i / 3) * 50, 60_000, "crypto_spot:BTC-USD");
    const asOf = btc[119]!.t + 60_000;
    const f = computeBaselineForecast({ instrumentId: "crypto_spot:BTC-USD", horizonMinutes: 60, asOf, bars: btc, ctx: ctx({ assetClass: "crypto_spot", phase: "24/7", timezone: "UTC" }) });
    expect(f.status).toBe("ok");
    expect(f.sampleSize).toBe(60);
    // Crossing UTC midnight is fine for crypto
    const late = makeBars(Date.UTC(2026, 11, 26, 22, 0), 100, (i) => 49000 + i, 60_000, "crypto_spot:BTC-USD");
    const f2 = computeBaselineForecast({ instrumentId: "crypto_spot:BTC-USD", horizonMinutes: 60, asOf: late[99]!.t + 60_000, bars: late, ctx: ctx({ assetClass: "crypto_spot", phase: "24/7", timezone: "UTC" }) });
    expect(f2.status).toBe("ok");
  });

  test("5m interval uses 5m bars and supports h=15,30,60", () => {
    const five = makeBars(open, 80, (i) => 100 + Math.sin(i / 3), 300_000);
    // 13:40 ET + 60m = 14:40 ET, inside the regular session.
    const asOf = five[49]!.t + 300_000;
    const f = computeBaselineForecast({ instrumentId: "us_equity:SPY", horizonMinutes: 60, asOf, bars: five, ctx: ctx({ interval: "5m" }) });
    expect(f.status).toBe("ok");
    expect(f.interval).toBe("5m");
    expect(f.horizonMinutes).toBe(60);
    expect(f.sampleSize).toBe(50 - 12);
    // The same horizon later in the session abstains when it would cross the close.
    const late = computeBaselineForecast({ instrumentId: "us_equity:SPY", horizonMinutes: 60, asOf: five[69]!.t + 300_000, bars: five, ctx: ctx({ interval: "5m" }) });
    expect(late.status).toBe("abstain");
    expect(late.reason).toBe("horizon_crosses_close");
  });

  test("deterministic: same inputs produce identical forecast", () => {
    const asOf = bars[100]!.t + 60_000;
    const a = computeBaselineForecast({ instrumentId: "us_equity:SPY", horizonMinutes: 15, asOf, bars, ctx: ctx() });
    const b = computeBaselineForecast({ instrumentId: "us_equity:SPY", horizonMinutes: 15, asOf, bars, ctx: ctx() });
    expect(a).toEqual(b);
  });
});
