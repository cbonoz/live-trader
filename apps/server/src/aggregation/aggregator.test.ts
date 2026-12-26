import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import type { Bar } from "@livetrader/contracts";
import { zonedTimeToUtc } from "../calendar/marketCalendar";
import { BarAggregator, bucketStart, detectGaps, rollupBars } from "./aggregator";
import type { TradeTick } from "../marketdata/types";

const spyCfg = { instrumentId: "us_equity:SPY", assetClass: "us_equity" as const, timezone: "America/New_York" };
const btcCfg = { instrumentId: "crypto_spot:BTC-USD", assetClass: "crypto_spot" as const, timezone: "America/New_York" };

const et = (d: string, hhmm: string) => zonedTimeToUtc(d, hhmm, "America/New_York");

function trade(ts: number, price: number, size: number, id?: string): TradeTick {
  return { instrumentId: "us_equity:SPY", ts, price, size, ...(id ? { id } : {}) };
}

describe("bar aggregator & rollups", () => {
  test("trades build 1m OHLCV bars and finalize at minute boundary", () => {
    const agg = new BarAggregator(spyCfg);
    const t0 = et("2026-12-23", "10:00");
    const e1 = agg.onTrade(trade(t0 + 1000, 100, 10, "a"));
    expect(e1[0]!.type).toBe("bar_update");
    agg.onTrade(trade(t0 + 2000, 101, 5, "b"));
    agg.onTrade(trade(t0 + 3000, 99, 7, "c"));
    const bars = agg.getBars("1m");
    expect(bars.length).toBe(1);
    expect(bars[0]).toMatchObject({ t: t0, o: 100, h: 101, l: 99, c: 99, v: 22, isClosed: false });
    // Next minute finalizes first bar
    const e2 = agg.onTrade(trade(t0 + 61_000, 102, 4, "d"));
    expect(e2.map((e) => e.type)).toEqual(["bar_close", "bar_update"]);
    const closed = agg.getBars("1m", { includeForming: false });
    expect(closed.length).toBe(1);
    expect(closed[0]).toMatchObject({ t: t0, isClosed: true, c: 99, v: 22 });
    // Clock finalizes the forming bar
    const fin = agg.onClock(t0 + 121_000);
    expect(fin[0]!.type).toBe("bar_close");
    expect(agg.getBars("1m", { includeForming: false }).length).toBe(2);
  });

  test("duplicate trades are ignored; late trades within watermark correct closed bars", () => {
    const agg = new BarAggregator(spyCfg);
    const t0 = et("2026-12-23", "10:00");
    agg.onTrade(trade(t0 + 1000, 100, 10, "a"));
    agg.onTrade(trade(t0 + 2000, 101, 5, "b"));
    agg.onTrade(trade(t0 + 3000, 99, 7, "c"));
    const dup = agg.onTrade(trade(t0 + 2000, 101, 5, "b"));
    expect(dup).toEqual([]);
    expect(agg.getBars("1m")[0]!.v).toBe(22);
    agg.onTrade(trade(t0 + 61_000, 102, 4, "d"));
    // Late trade for prior minute within watermark (tick.ts + 2000 >= lastTradeTs)
    const late = agg.onTrade(trade(t0 + 59_000, 103, 2, "late"));
    expect(late[0]!.type).toBe("bar_correction");
    expect(late[0]!.type === "bar_correction" && late[0]!.bar).toMatchObject({ t: t0, h: 103, l: 99, c: 103, v: 24 });
    // Out-of-order beyond watermark is ignored
    const stale = agg.onTrade(trade(t0 + 10_000, 50, 100, "stale"));
    expect(stale).toEqual([]);
    expect(agg.getBars("1m")[0]!.l).toBe(99);
  });

  test("rollups: 1m -> 5m, 15m, 1h, 1d are session-anchored", () => {
    const t0 = et("2026-12-23", "09:30");
    const bars: Bar[] = [];
    for (let i = 0; i < 65; i++) {
      const c = 100 + i * 0.1;
      bars.push({ instrumentId: "us_equity:SPY", interval: "1m", t: t0 + i * 60_000, o: c - 0.05, h: c + 0.2, l: c - 0.3, c, v: 10 + i, session: "regular", isClosed: true });
    }
    const five = rollupBars(bars, "5m", "us_equity", "America/New_York");
    expect(five.length).toBe(13);
    expect(five[0]!.t).toBe(t0);
    expect(five[0]!.o).toBeCloseTo(bars[0]!.o);
    expect(five[0]!.h).toBeCloseTo(Math.max(...bars.slice(0, 5).map((b) => b.h)));
    expect(five[0]!.l).toBeCloseTo(Math.min(...bars.slice(0, 5).map((b) => b.l)));
    expect(five[0]!.v).toBe(bars.slice(0, 5).reduce((a, b) => a + b.v, 0));
    const fifteen = rollupBars(bars, "15m", "us_equity", "America/New_York");
    expect(fifteen[0]!.t).toBe(t0);
    expect(fifteen.length).toBe(5);
    const hourly = rollupBars(bars, "1h", "us_equity", "America/New_York");
    expect(hourly[0]!.t).toBe(t0);
    expect(hourly.length).toBe(2);
    expect(hourly.reduce((a, b) => a + b.v, 0)).toBe(bars.reduce((a, b) => a + b.v, 0));
    const daily = rollupBars(bars, "1d", "us_equity", "America/New_York");
    expect(daily.length).toBe(1);
    expect(daily[0]!.t).toBe(t0);
    expect(daily[0]!.v).toBe(bars.reduce((a, b) => a + b.v, 0));
    // Crypto buckets align to UTC clock
    const cryptoBar: Bar = { ...bars[0]!, instrumentId: "crypto_spot:BTC-USD", t: Date.UTC(2026, 11, 26, 13, 42) };
    expect(bucketStart(cryptoBar.t, "5m", "crypto_spot", "UTC")).toBe(Date.UTC(2026, 11, 26, 13, 40));
    expect(bucketStart(Date.UTC(2026, 11, 26, 13, 42), "1d", "crypto_spot", "UTC")).toBe(Date.UTC(2026, 11, 26));
  });

  test("session boundary rolls prevClose and resets day OHLCV", () => {
    const agg = new BarAggregator({ instrumentId: "crypto_spot:BTC-USD", assetClass: "crypto_spot", timezone: "UTC" });
    const day1 = Date.UTC(2026, 11, 25, 23, 59, 30);
    agg.onTrade({ instrumentId: "crypto_spot:BTC-USD", ts: day1, price: 49000, size: 1, id: "1" });
    const day2 = Date.UTC(2026, 11, 26, 0, 0, 10);
    agg.onTrade({ instrumentId: "crypto_spot:BTC-USD", ts: day2, price: 49500, size: 2, id: "2" });
    const q = agg.getQuoteState()!;
    expect(q.prevClose).toBe(49000);
    expect(q.open).toBe(49500);
    expect(q.volume).toBe(2);
    expect(q.last).toBe(49500);
    expect(q.changePct).toBeCloseTo(((49500 - 49000) / 49000) * 100, 8);
  });

  test("gap detection flags missing session minutes only", () => {
    const t0 = et("2026-12-23", "09:30");
    const mk = (i: number): Bar => ({ instrumentId: "us_equity:SPY", interval: "1m", t: t0 + i * 60_000, o: 100, h: 100, l: 100, c: 100, v: 1, session: "regular", isClosed: true });
    // bars at 09:30, 09:31, gap 09:32, 09:33, then next day 09:30 (overnight not a gap)
    const nextDay = et("2026-12-24", "09:30");
    const bars = [mk(0), mk(1), mk(3), { ...mk(0), t: nextDay }];
    const gaps = detectGaps(bars, "us_equity", "America/New_York");
    expect(gaps).toEqual([t0 + 2 * 60_000]);
  });

  test("property: randomized tick streams satisfy OHLCV invariants, volume sums, final close, idempotent replay", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ offsetMs: fc.integer({ min: 0, max: 300_000 }), price: fc.double({ min: 50, max: 500, noNaN: true }), size: fc.double({ min: 0, max: 1000, noNaN: true }) }), { minLength: 1, maxLength: 300 }),
        (ticks) => {
          const t0 = et("2026-12-23", "10:00");
          const sorted = [...ticks].sort((a, b) => a.offsetMs - b.offsetMs);
          const run = () => {
            const agg = new BarAggregator(spyCfg);
            for (const t of sorted) agg.onTrade(trade(t0 + t.offsetMs, t.price, t.size));
            return agg;
          };
          const agg = run();
          const bars = agg.getBars("1m");
          for (const b of bars) {
            expect(b.l).toBeLessThanOrEqual(Math.min(b.o, b.c));
            expect(b.h).toBeGreaterThanOrEqual(Math.max(b.o, b.c));
            expect(b.v).toBeGreaterThanOrEqual(0);
          }
          for (const interval of ["5m", "15m", "1h", "1d"] as const) {
            const rolled = agg.getBars(interval);
            expect(rolled.reduce((a, b) => a + b.v, 0)).toBeCloseTo(bars.reduce((a, b) => a + b.v, 0), 6);
          }
          const totalVol = sorted.reduce((a, t) => a + t.size, 0);
          expect(bars.reduce((a, b) => a + b.v, 0)).toBeCloseTo(totalVol, 6);
          const lastBar = bars[bars.length - 1]!;
          expect(lastBar.c).toBeCloseTo(sorted[sorted.length - 1]!.price, 10);
          // Idempotent replay
          const again = run().getBars("1m");
          expect(again).toEqual(bars);
        },
      ),
      { numRuns: 40 },
    );
  });
});
