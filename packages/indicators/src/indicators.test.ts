import { describe, expect, test } from "bun:test";
import { ALL_INDICATORS, INDICATORS, PRESETS, buildTechnicalsSummary, computeSeries, computeSnapshot, indicatorKey, makeIndicatorConfig } from "./index";
import type { OhlcvBar } from "./types";

/** Deterministic fixture: 320 one-minute bars with trend changes, volume, and a gap. */
function makeFixture(n = 320): OhlcvBar[] {
  const bars: OhlcvBar[] = [];
  let price = 100;
  let seed = 123456789;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  const start = Date.UTC(2026, 11, 21, 14, 30); // session day
  for (let i = 0; i < n; i++) {
    const drift = i < 100 ? 0.02 : i < 200 ? -0.025 : 0.015;
    const vol = 0.35 + rnd() * 0.5;
    const o = price;
    const c = Math.max(1, price + drift + (rnd() - 0.5) * vol * 2);
    const h = Math.max(o, c) + rnd() * 0.25;
    const l = Math.min(o, c) - rnd() * 0.25;
    const v = Math.round(500 + rnd() * 2000 + (i % 30 === 0 ? 4000 : 0));
    // Force a session boundary partway through (next day) so session indicators reset.
    const dayOffset = i >= 150 ? 86_400_000 : 0;
    bars.push({ t: start + i * 60_000 + dayOffset, o, h, l, c, v });
    price = c;
  }
  return bars;
}

const fixture = makeFixture();

describe("indicator library (24 indicators)", () => {
  test("registry contains all 24 indicators with metadata, defaults and warmup", () => {
    expect(ALL_INDICATORS.length).toBe(24);
    for (const def of ALL_INDICATORS) {
      expect(def.outputs.length).toBeGreaterThan(0);
      expect(def.name.length).toBeGreaterThan(0);
      expect(def.pane === "overlay" || def.pane === "oscillator").toBe(true);
      expect(def.warmup(def.defaults)).toBeGreaterThanOrEqual(1);
    }
    const keys = ALL_INDICATORS.map((d) => indicatorKey(d.id));
    expect(new Set(keys).size).toBe(24);
    expect(indicatorKey("rsi", { period: 14 })).toBe("rsi:14");
    expect(indicatorKey("bollinger", { period: 20, mult: 2 })).toBe("bollinger:20:2");
    expect(indicatorKey("vwap")).toBe("vwap");
  });

  test("batch output arrays align to bars, tolerate short inputs, and never mutate inputs", () => {
    const few = fixture.slice(0, 3);
    const snapshot = JSON.stringify(few);
    for (const def of ALL_INDICATORS) {
      const full = computeSeries(def.id, def.defaults, fixture, { timezone: "UTC" });
      for (const [name, arr] of Object.entries(full.values)) {
        expect(arr.length).toBe(fixture.length);
        expect(full.values).toHaveProperty(name);
        for (const x of arr) expect(x === null || Number.isFinite(x)).toBe(true);
      }
      const tiny = computeSeries(def.id, def.defaults, few, { timezone: "UTC" });
      for (const arr of Object.values(tiny.values)) expect(arr.length).toBe(3);
      const empty = computeSeries(def.id, def.defaults, [], { timezone: "UTC" });
      for (const arr of Object.values(empty.values)) expect(arr.length).toBe(0);
    }
    expect(JSON.stringify(few)).toBe(snapshot);
  });

  test("incremental state equals batch recompute at every bar for every indicator", () => {
    for (const def of ALL_INDICATORS) {
      const state = def.createState(def.defaults, { timezone: "UTC" });
      const batch = computeSeries(def.id, def.defaults, fixture, { timezone: "UTC" });
      for (let i = 0; i < fixture.length; i++) {
        const latest = state.update(fixture[i]!);
        for (const [name, arr] of Object.entries(batch.values)) {
          // Chikou is a backward-displaced close that by definition uses later bars for display only;
          // incremental state cannot (and must not) know future bars. It is never used in signals.
          if (def.id === "ichimoku" && name === "chikou") continue;
          const expected = arr[i] ?? null;
          const got = latest.values[name] ?? null;
          if (expected === null) expect(got).toBeNull();
          else expect(Math.abs(got! - expected)).toBeLessThan(1e-9);
        }
      }
      // Forming bar handling: provisional value differs when forming bar differs from last closed bar
      const forming = { ...fixture[fixture.length - 1]!, c: fixture[fixture.length - 1]!.c + 5, h: fixture[fixture.length - 1]!.h + 5 } as OhlcvBar;
      const withForming = def.createState(def.defaults, { timezone: "UTC" });
      for (const b of fixture) withForming.update(b);
      const provisional = withForming.update(fixture[fixture.length - 1]!, forming);
      expect(provisional.includesFormingBar).toBe(true);
      expect(provisional.asOf).toBe(forming.t);
    }
  });

  test("warm-up periods return nulls instead of seeded zeros", () => {
    const small = fixture.slice(0, 5);
    const rsi = computeSeries("rsi", { period: 14 }, small, { timezone: "UTC" }).values.rsi!;
    expect(rsi.every((x) => x === null)).toBe(true);
    const sma = computeSeries("sma", { period: 20 }, small, { timezone: "UTC" }).values.sma!;
    expect(sma.every((x) => x === null)).toBe(true);
    const macd = computeSeries("macd", { fast: 12, slow: 26, signal: 9 }, small, { timezone: "UTC" });
    expect(macd.values.macd!.every((x) => x === null)).toBe(true);
    expect(macd.values.signal!.every((x) => x === null)).toBe(true);
  });

  test("edge cases: flat prices, zero volume, and all-down bars", () => {
    const flat: OhlcvBar[] = Array.from({ length: 80 }, (_, i) => ({ t: Date.UTC(2026, 11, 21, 14, 30) + i * 60_000, o: 50, h: 50, l: 50, c: 50, v: 0 }));
    const down: OhlcvBar[] = Array.from({ length: 80 }, (_, i) => {
      const c = 100 - i;
      return { t: Date.UTC(2026, 11, 21, 14, 30) + i * 60_000, o: c + 0.5, h: c + 0.6, l: c - 0.2, c, v: 100 };
    });
    for (const def of ALL_INDICATORS) {
      for (const bars of [flat, down]) {
        const out = computeSeries(def.id, def.defaults, bars, { timezone: "UTC" });
        for (const arr of Object.values(out.values)) {
          expect(arr.length).toBe(bars.length);
          for (const x of arr) expect(x === null || (Number.isFinite(x) && Math.abs(x) < 1e12)).toBe(true);
        }
      }
    }
    const rsiDown = computeSeries("rsi", { period: 14 }, down, { timezone: "UTC" }).values.rsi!;
    expect(rsiDown[rsiDown.length - 1]).toBe(0);
    const rsiUp = computeSeries("rsi", { period: 14 }, down.map((b, i) => ({ ...b, c: 100 + i, o: 99 + i, h: 101 + i, l: 98 + i })), { timezone: "UTC" }).values.rsi!;
    expect(rsiUp[rsiUp.length - 1]).toBe(100);
    const flatBands = computeSeries("bollinger", { period: 20, mult: 2 }, flat, { timezone: "UTC" }).values;
    expect(flatBands.upper![60]).toBe(50);
    expect(flatBands.lower![60]).toBe(50);
    const zeroVolVwap = computeSeries("vwap", { bands: true }, flat, { timezone: "UTC" }).values.vwap!;
    expect(zeroVolVwap[10]).toBeNull();
  });

  test("golden reference values on a small hand-checkable series", () => {
    const closes = [10, 11, 12, 11, 12, 13, 14, 13, 14, 15, 16, 15, 16, 17, 18];
    const bars: OhlcvBar[] = closes.map((c, i) => ({ t: Date.UTC(2026, 11, 21, 14, 30) + i * 60_000, o: c - 0.5, h: c + 0.5, l: c - 1, c, v: 100 + i }));
    const sma = computeSeries("sma", { period: 5 }, bars, { timezone: "UTC" }).values.sma!;
    expect(sma[3]).toBeNull();
    expect(sma[4]).toBeCloseTo((10 + 11 + 12 + 11 + 12) / 5, 10);
    expect(sma[14]).toBeCloseTo((16 + 15 + 16 + 17 + 18) / 5, 10);
    const ema = computeSeries("ema", { period: 5 }, bars, { timezone: "UTC" }).values.ema!;
    const seed = (10 + 11 + 12 + 11 + 12) / 5;
    expect(ema[4]).toBeCloseTo(seed, 10);
    expect(ema[5]).toBeCloseTo(closes[5]! * (2 / 6) + seed * (4 / 6), 10);
    const rsi = computeSeries("rsi", { period: 5 }, bars, { timezone: "UTC" }).values.rsi!;
    // Deltas 1..5 = +1,+1,-1,+1,+1 => avg gain 0.8, avg loss 0.2 => RSI 80.
    expect(rsi[5]).toBeCloseTo(80, 10);
    const atr = computeSeries("atr", { period: 5 }, bars, { timezone: "UTC" }).values.atr!;
    // TR: first=1.5; others: |h-prevC| <=1.5 or |l-prevC| up to 2 depending on up/down.
    // For closes: 10,11,12,11,12,13 => TRs: 1.5, 1.5, 1.5, max(1,0.5,2)=2, 1.5, 1.5 => ATR(5) at idx5 = mean(1.5,1.5,1.5,2,1.5)=1.6
    expect(atr[4]).toBeCloseTo(1.6, 10);
    expect(atr[5]).toBeCloseTo(1.58, 10);
    const roc = computeSeries("roc", { period: 5 }, bars, { timezone: "UTC" }).values.roc!;
    expect(roc[5]).toBeCloseTo(((13 - 10) / 10) * 100, 10);
    const willr = computeSeries("willr", { period: 5 }, bars, { timezone: "UTC" }).values.willr!;
    expect(willr[4]).toBeCloseTo((-100 * (12.5 - 12)) / (12.5 - 9), 10);
    const stoch = computeSeries("stoch", { kPeriod: 5, kSmooth: 1, dSmooth: 1 }, bars, { timezone: "UTC" }).values.k!;
    expect(stoch[4]).toBeCloseTo(((12 - 9) / (12.5 - 9)) * 100, 10);
    const boll = computeSeries("bollinger", { period: 5, mult: 2 }, bars, { timezone: "UTC" }).values;
    const win = [10, 11, 12, 11, 12];
    const mean = 11.2;
    const sd = Math.sqrt(win.reduce((a, x) => a + (x - mean) ** 2, 0) / 5);
    expect(boll.middle![4]).toBeCloseTo(mean, 10);
    expect(boll.upper![4]).toBeCloseTo(mean + 2 * sd, 10);
    const ao = computeSeries("ao", { fast: 5, slow: 10 }, bars, { timezone: "UTC" }).values.ao!;
    expect(ao[8]).toBeNull();
    expect(ao[9]).not.toBeNull();
    const don = computeSeries("donchian", { period: 5 }, bars, { timezone: "UTC" }).values;
    expect(don.upper![4]).toBeCloseTo(12.5, 10);
    expect(don.lower![4]).toBeCloseTo(9, 10);
    const cci = computeSeries("cci", { period: 5 }, bars, { timezone: "UTC" }).values.cci!;
    expect(cci[4]).not.toBeNull();
    const obv = computeSeries("obv", {}, bars, { timezone: "UTC" }).values.obv!;
    expect(obv[1]).toBe(101);
    expect(obv[2]).toBe(101 + 102);
    expect(obv[3]).toBe(101 + 102 - 103);
    const cmf = computeSeries("cmf", { period: 5 }, bars, { timezone: "UTC" }).values.cmf!;
    expect(cmf[5]).not.toBeNull();
    const mfi = computeSeries("mfi", { period: 5 }, bars, { timezone: "UTC" }).values.mfi!;
    // Positive flows at bars 1,2,4,5; negative flow at bar 3 (tp 11.833 -> 10.833 with 103 volume).
    expect(mfi[5]).toBeCloseTo(81.38778460426454, 8);
    const adx = computeSeries("adx", { period: 5 }, bars, { timezone: "UTC" }).values.adx!;
    expect(adx[8]).toBeNull();
    expect(adx[9]).not.toBeNull();
    const kc = computeSeries("keltner", { emaPeriod: 5, atrPeriod: 5, mult: 2 }, bars, { timezone: "UTC" }).values;
    expect(kc.middle![5]).toBeCloseTo(seed * (4 / 6) + closes[5]! * (2 / 6), 10);
    expect(kc.upper![5]).toBeCloseTo(kc.middle![5]! + 2 * 1.58, 10);
    const psar = computeSeries("psar", { step: 0.02, max: 0.2 }, bars, { timezone: "UTC" }).values.psar!;
    expect(psar.length).toBe(bars.length);
    expect(psar[10]).not.toBeNull();
    const st = computeSeries("supertrend", { atrPeriod: 5, mult: 3 }, bars, { timezone: "UTC" }).values;
    // Bar 5: hl2 = (13.5+12)/2 = 12.75, ATR(5) = 1.58; lower band tightens to 12.75 - 3*1.58.
    expect(st.supertrend![5]).toBeCloseTo(12.75 - 3 * 1.58, 10);
    expect(st.direction![5]).toBe(1);
    const ich = computeSeries("ichimoku", { tenkan: 5, kijun: 5, senkouB: 5, displacement: 5, chikou: 5 }, bars, { timezone: "UTC" }).values;
    expect(ich.tenkan![4]).not.toBeNull();
    expect(ich.kijun![4]).not.toBeNull();
    expect(ich.senkouA![8]).toBeNull();
    expect(ich.senkouA![9]).not.toBeNull();
    expect(ich.chikou![0]).toBe(13);
    expect(ich.chikou![9]).toBe(18);
    expect(ich.chikou![10]).toBeNull();
    const vwap = computeSeries("vwap", { bands: true }, bars, { timezone: "UTC" }).values.vwap!;
    expect(vwap[0]).toBeCloseTo((10.5 + 9 + 10) / 3, 10);
    const profile = computeSeries("volprofile", { rows: 24, valueAreaPct: 0.7 }, bars, { timezone: "UTC" });
    expect(profile.values.poc![14]).not.toBeNull();
    expect(profile.meta?.histogram).toBeDefined();
    const pivots = computeSeries("pivots", {}, fixture, { timezone: "UTC" }).values;
    expect(pivots.p![0]).toBeNull();
    expect(pivots.p![fixture.length - 1]).not.toBeNull();
  });

  test("session-anchored indicators reset at the session boundary", () => {
    // Two sessions: day 1 bars around 100, day 2 bars around 200.
    const day1 = Date.UTC(2026, 11, 21, 14, 30);
    const day2 = Date.UTC(2026, 11, 22, 14, 30);
    const bars: OhlcvBar[] = [];
    for (let i = 0; i < 10; i++) bars.push({ t: day1 + i * 60_000, o: 100, h: 101, l: 99, c: 100, v: 10 });
    bars.push({ t: day2, o: 200, h: 201, l: 199, c: 200, v: 10 });
    const vwap = computeSeries("vwap", { bands: true }, bars, { timezone: "America/New_York" }).values.vwap!;
    expect(vwap[9]).toBeCloseTo(100, 10);
    expect(vwap[10]).toBeCloseTo(200, 10);
    const pivots = computeSeries("pivots", {}, bars, { timezone: "America/New_York" }).values;
    expect(pivots.p![9]).toBeNull();
    expect(pivots.p![10]).toBeCloseTo((101 + 99 + 100) / 3, 10);
    const profile = computeSeries("volprofile", { rows: 24, valueAreaPct: 0.7 }, bars, { timezone: "America/New_York" }).values;
    expect(profile.poc![10]).toBeCloseTo(200, 0);
    expect(profile.vah![10]).toBeLessThan(210);
  });

  test("snapshot bundles canonical + active indicators, warmup metadata, and technicals summary", () => {
    const bars = fixture.slice(0, 220);
    const snap = computeSnapshot("us_equity:SPY", "1m", bars, {
      includeFormingBar: false,
      configs: [makeIndicatorConfig("rsi", { period: 14 }), makeIndicatorConfig("sma", { period: 200 })],
      ctx: { timezone: "America/New_York" },
    });
    expect(snap.finalized).toBe(true);
    expect(snap.values["rsi:14"]?.rsi).not.toBeNull();
    expect(snap.values["sma:200"]?.sma).not.toBeNull();
    const sma50 = snap.latest.find((l) => l.key === "sma:50")!;
    expect(sma50.state).not.toBe("warming_up");
    const shortSnap = computeSnapshot("us_equity:SPY", "1m", bars.slice(0, 10), { includeFormingBar: true, ctx: { timezone: "America/New_York" } });
    const warm = shortSnap.latest.find((l) => l.key === "sma:50")!;
    expect(warm.state).toBe("warming_up");
    expect(warm.warmupRemaining).toBe(40);
    expect(shortSnap.includesFormingBar).toBe(true);
    const summary = buildTechnicalsSummary({ snapshot: snap, close: bars[bars.length - 1]!.c, previous: snap.values });
    expect(summary.lines.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(summary)).not.toMatch(/buy|sell|strong buy/i);
    for (const preset of Object.values(PRESETS)) {
      for (const cfg of preset) expect(INDICATORS[cfg.indicatorId]).toBeDefined();
    }
  });
});
