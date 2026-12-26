import {
  clean,
  ema,
  highest,
  lowest,
  resolvedBool,
  resolvedNumber,
  rma,
  rollingSum,
  sessionDateKey,
  sma,
  stdev,
  trueRange,
} from "./math";
import type {
  IndicatorComputation,
  IndicatorContext,
  IndicatorDef,
  IndicatorParams,
  IndicatorStateLabel,
  IndicatorStateful,
  LatestValues,
  OhlcvBar,
} from "./types";

function resolve(defaults: IndicatorParams, params?: IndicatorParams): IndicatorParams {
  return { ...defaults, ...(params ?? {}) };
}

function lastOf(values: Record<string, (number | null)[]>): Record<string, number | null> {
  const out: Record<string, number | null> = {};
  for (const [k, arr] of Object.entries(values)) out[k] = arr.length ? (arr[arr.length - 1] ?? null) : null;
  return out;
}

function makeState(def: IndicatorDef, params?: IndicatorParams, ctx?: IndicatorContext): IndicatorStateful {
  const merged = resolve(def.defaults, params);
  let closed: OhlcvBar[] = [];
  let latest: LatestValues = { values: {}, includesFormingBar: false, asOf: null };

  const recompute = (formingBar?: OhlcvBar | null): LatestValues => {
    const key = ctx?.timezone ?? "UTC";
    // Store bars in UTC ascending order; forming bar replaces any same-timestamp closed bar.
    const bars = formingBar ? [...closed, formingBar] : closed;
    const comp = def.compute(bars, merged, { timezone: key });
    latest = {
      values: lastOf(comp.values),
      includesFormingBar: Boolean(formingBar),
      asOf: bars.length ? bars[bars.length - 1]!.t : null,
    };
    return latest;
  };

  return {
    meta: def,
    params: merged,
    update(closedBar, formingBar) {
      const last = closed[closed.length - 1];
      if (last && last.t === closedBar.t) closed[closed.length - 1] = closedBar;
      else if (!last || closedBar.t > last.t) closed.push(closedBar);
      else {
        closed.push(closedBar);
        closed.sort((a, b) => a.t - b.t);
      }
      return recompute(formingBar ?? null);
    },
    snapshot() {
      if (latest.asOf === null && closed.length > 0) recompute(null);
      return latest;
    },
  };
}

function defineIndicator(meta: Omit<IndicatorDef, "compute" | "createState"> & { compute: IndicatorDef["compute"] }): IndicatorDef {
  const def = meta as IndicatorDef;
  def.createState = (params?: IndicatorParams, ctx?: IndicatorContext) => makeState(def, params, ctx);
  return def;
}

const pct = (v: number | null, base: number | null): number | null => (v !== null && base !== null && base !== 0 ? (v / base) * 100 : null);

/* 1. SMA */
const smaDef = defineIndicator({
  id: "sma",
  name: "Simple Moving Average",
  pane: "overlay",
  defaults: { period: 20 },
  outputs: ["sma"],
  format: "price",
  description: "Arithmetic mean of close over the last N bars.",
  warmup: (p) => resolvedNumber(p, "period", 20),
  state: (v, prev) => {
    if (v.sma === null || v.sma === undefined) return "warming_up";
    return prev?.sma != null ? (v.sma > prev.sma ? "bullish" : v.sma < prev.sma ? "bearish" : "neutral") : "neutral";
  },
  compute(bars, params) {
    const p = resolvedNumber(resolve(this.defaults, params), "period", 20);
    return { values: { sma: clean(sma(bars.map((b) => b.c), p)) } };
  },
});

/* 2. EMA */
const emaDef = defineIndicator({
  id: "ema",
  name: "Exponential Moving Average",
  pane: "overlay",
  defaults: { period: 9 },
  outputs: ["ema"],
  format: "price",
  description: "Recursive EMA seeded with SMA(period) and smoothed by k=2/(period+1).",
  warmup: (p) => resolvedNumber(p, "period", 9),
  state: (v, prev) => {
    if (v.ema == null) return "warming_up";
    return prev?.ema != null ? (v.ema > prev.ema ? "bullish" : v.ema < prev.ema ? "bearish" : "neutral") : "neutral";
  },
  compute(bars, params) {
    const p = resolvedNumber(resolve(this.defaults, params), "period", 9);
    return { values: { ema: clean(ema(bars.map((b) => b.c), p)) } };
  },
});

/* 3. VWAP */
const vwapDef = defineIndicator({
  id: "vwap",
  name: "VWAP",
  pane: "overlay",
  defaults: { bands: true },
  outputs: ["vwap", "upper1", "lower1", "upper2", "lower2"],
  format: "price",
  description: "Session-anchored volume-weighted average price with optional 1σ/2σ volume-weighted bands.",
  warmup: () => 1,
  keyOf: (p) => (p.bands === false ? "vwap:nobands" : "vwap"),
  state: (v, prev) => {
    if (v.vwap == null) return "warming_up";
    if (prev?.vwap != null) return v.vwap > prev.vwap ? "bullish" : v.vwap < prev.vwap ? "bearish" : "neutral";
    return "neutral";
  },
  compute(bars, params, ctx) {
    const p = resolve(this.defaults, params);
    const withBands = resolvedBool(p, "bands", true);
    const tz = ctx?.timezone ?? "UTC";
    const n = bars.length;
    const vwap = new Array<number>(n).fill(NaN);
    const u1 = new Array<number>(n).fill(NaN);
    const l1 = new Array<number>(n).fill(NaN);
    const u2 = new Array<number>(n).fill(NaN);
    const l2 = new Array<number>(n).fill(NaN);
    let key = "";
    let pv = 0;
    let pv2 = 0;
    let vol = 0;
    for (let i = 0; i < n; i++) {
      const b = bars[i]!;
      const k = sessionDateKey(b.t, tz);
      if (k !== key) {
        key = k;
        pv = 0;
        pv2 = 0;
        vol = 0;
      }
      const tp = (b.h + b.l + b.c) / 3;
      const v = Math.max(0, b.v);
      pv += tp * v;
      pv2 += tp * tp * v;
      vol += v;
      if (vol > 0) {
        const mean = pv / vol;
        vwap[i] = mean;
        if (withBands) {
          const variance = Math.max(0, pv2 / vol - mean * mean);
          const sd = Math.sqrt(variance);
          u1[i] = mean + sd;
          l1[i] = mean - sd;
          u2[i] = mean + 2 * sd;
          l2[i] = mean - 2 * sd;
        }
      }
    }
    const values: Record<string, (number | null)[]> = { vwap: clean(vwap) };
    if (withBands) {
      values.upper1 = clean(u1);
      values.lower1 = clean(l1);
      values.upper2 = clean(u2);
      values.lower2 = clean(l2);
    }
    return { values };
  },
});

/* 4. Bollinger Bands */
const bollingerDef = defineIndicator({
  id: "bollinger",
  name: "Bollinger Bands",
  pane: "overlay",
  defaults: { period: 20, mult: 2 },
  outputs: ["middle", "upper", "lower", "percentB", "bandwidth"],
  format: "price",
  description: "SMA(period) ± mult × population standard deviation; %B and bandwidth included.",
  warmup: (p) => resolvedNumber(p, "period", 20),
  state: (v) => {
    if (v.middle == null) return "warming_up";
    if (v.percentB != null && v.percentB > 1) return "overbought";
    if (v.percentB != null && v.percentB < 0) return "oversold";
    return "neutral";
  },
  compute(bars, params) {
    const p = resolve(this.defaults, params);
    const period = resolvedNumber(p, "period", 20);
    const mult = resolvedNumber(p, "mult", 2);
    const closes = bars.map((b) => b.c);
    const mid = sma(closes, period);
    const sd = stdev(closes, period);
    const n = bars.length;
    const upper = new Array<number>(n).fill(NaN);
    const lower = new Array<number>(n).fill(NaN);
    const percentB = new Array<number>(n).fill(NaN);
    const bandwidth = new Array<number>(n).fill(NaN);
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(mid[i]!) || !Number.isFinite(sd[i]!)) continue;
      upper[i] = mid[i]! + mult * sd[i]!;
      lower[i] = mid[i]! - mult * sd[i]!;
      const width = upper[i]! - lower[i]!;
      percentB[i] = width > 0 ? (closes[i]! - lower[i]!) / width : 0.5;
      bandwidth[i] = mid[i]! > 0 ? width / mid[i]! : NaN;
    }
    return { values: { middle: clean(mid), upper: clean(upper), lower: clean(lower), percentB: clean(percentB), bandwidth: clean(bandwidth) } };
  },
});

/* 5. Keltner Channels */
const keltnerDef = defineIndicator({
  id: "keltner",
  name: "Keltner Channels",
  pane: "overlay",
  defaults: { emaPeriod: 20, atrPeriod: 10, mult: 2 },
  outputs: ["middle", "upper", "lower"],
  format: "price",
  description: "EMA(emaPeriod) ± mult × Wilder ATR(atrPeriod).",
  warmup: (p) => Math.max(resolvedNumber(p, "emaPeriod", 20), resolvedNumber(p, "atrPeriod", 10)) + 1,
  state: (v) => {
    if (v.middle == null) return "warming_up";
    if (v.upper != null && v.middle != null && v.upper > v.middle) return "neutral";
    return "neutral";
  },
  compute(bars, params) {
    const p = resolve(this.defaults, params);
    const emaP = resolvedNumber(p, "emaPeriod", 20);
    const atrP = resolvedNumber(p, "atrPeriod", 10);
    const mult = resolvedNumber(p, "mult", 2);
    const closes = bars.map((b) => b.c);
    const high = bars.map((b) => b.h);
    const low = bars.map((b) => b.l);
    const mid = ema(closes, emaP);
    const atr = rma(trueRange(high, low, closes), atrP);
    const n = bars.length;
    const upper = new Array<number>(n).fill(NaN);
    const lower = new Array<number>(n).fill(NaN);
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(mid[i]!) || !Number.isFinite(atr[i]!)) continue;
      upper[i] = mid[i]! + mult * atr[i]!;
      lower[i] = mid[i]! - mult * atr[i]!;
    }
    return { values: { middle: clean(mid), upper: clean(upper), lower: clean(lower) } };
  },
});

/* 6. Donchian Channels */
const donchianDef = defineIndicator({
  id: "donchian",
  name: "Donchian Channels",
  pane: "overlay",
  defaults: { period: 20 },
  outputs: ["upper", "middle", "lower"],
  format: "price",
  description: "Highest high and lowest low over the last N bars, with midpoint.",
  warmup: (p) => resolvedNumber(p, "period", 20),
  state: (v, prev) => {
    if (v.upper == null || v.lower == null) return "warming_up";
    if (prev?.upper != null && v.upper > prev.upper) return "bullish";
    if (prev?.lower != null && v.lower < prev.lower) return "bearish";
    return "neutral";
  },
  compute(bars, params) {
    const period = resolvedNumber(resolve(this.defaults, params), "period", 20);
    const up = highest(bars.map((b) => b.h), period);
    const lo = lowest(bars.map((b) => b.l), period);
    const mid = up.map((u, i) => (Number.isFinite(u) && Number.isFinite(lo[i]!) ? (u + lo[i]!) / 2 : NaN));
    return { values: { upper: clean(up), middle: clean(mid), lower: clean(lo) } };
  },
});

/* 7. Ichimoku Cloud */
const ichimokuDef = defineIndicator({
  id: "ichimoku",
  name: "Ichimoku Cloud",
  pane: "overlay",
  defaults: { tenkan: 9, kijun: 26, senkouB: 52, displacement: 26, chikou: 26 },
  outputs: ["tenkan", "kijun", "senkouA", "senkouB", "chikou"],
  format: "price",
  description:
    "Tenkan/kijun midpoints; Senkou A/B are displaced forward and Chikou is displaced backward (chikou uses later closes only for display, never for signals).",
  warmup: (p) => resolvedNumber(p, "senkouB", 52),
  state: (v) => {
    if (v.tenkan == null || v.kijun == null) return "warming_up";
    return v.tenkan > v.kijun ? "bullish" : v.tenkan < v.kijun ? "bearish" : "neutral";
  },
  compute(bars, params) {
    const p = resolve(this.defaults, params);
    const pT = resolvedNumber(p, "tenkan", 9);
    const pK = resolvedNumber(p, "kijun", 26);
    const pB = resolvedNumber(p, "senkouB", 52);
    const disp = resolvedNumber(p, "displacement", 26);
    const lag = resolvedNumber(p, "chikou", 26);
    const n = bars.length;
    const high = bars.map((b) => b.h);
    const low = bars.map((b) => b.l);
    const closes = bars.map((b) => b.c);
    const highT = highest(high, pT);
    const lowT = lowest(low, pT);
    const tenkan = highT.map((h, i) => (Number.isFinite(h) && Number.isFinite(lowT[i]!) ? (h + lowT[i]!) / 2 : NaN));
    const lowK = lowest(low, pK);
    const highK = highest(high, pK);
    const kijun = highK.map((h, i) => (Number.isFinite(h) && Number.isFinite(lowK[i]!) ? (h + lowK[i]!) / 2 : NaN));
    const rawA = tenkan.map((t, i) => (Number.isFinite(t) && Number.isFinite(kijun[i]!) ? (t + kijun[i]!) / 2 : NaN));
    const highB = highest(high, pB);
    const lowB = lowest(low, pB);
    const rawB = highB.map((h, i) => (Number.isFinite(h) && Number.isFinite(lowB[i]!) ? (h + lowB[i]!) / 2 : NaN));
    const senkouA = new Array<number>(n).fill(NaN);
    const senkouB = new Array<number>(n).fill(NaN);
    const chikou = new Array<number>(n).fill(NaN);
    for (let i = 0; i < n; i++) {
      if (i - disp >= 0) {
        senkouA[i] = rawA[i - disp]!;
        senkouB[i] = rawB[i - disp]!;
      }
      if (i + lag < n) chikou[i] = closes[i + lag]!;
    }
    return { values: { tenkan: clean(tenkan), kijun: clean(kijun), senkouA: clean(senkouA), senkouB: clean(senkouB), chikou: clean(chikou) } };
  },
});

/* 8. Parabolic SAR */
const psarDef = defineIndicator({
  id: "psar",
  name: "Parabolic SAR",
  pane: "overlay",
  defaults: { step: 0.02, max: 0.2 },
  outputs: ["psar", "direction"],
  format: "price",
  description: "Wilder's Parabolic SAR with step/max acceleration; direction 1 = up, -1 = down.",
  warmup: () => 2,
  state: (v) => {
    if (v.direction == null) return "warming_up";
    return v.direction > 0 ? "bullish" : "bearish";
  },
  compute(bars, params) {
    const p = resolve(this.defaults, params);
    const step = resolvedNumber(p, "step", 0.02);
    const maxAf = resolvedNumber(p, "max", 0.2);
    const n = bars.length;
    const psar = new Array<number>(n).fill(NaN);
    const dir = new Array<number>(n).fill(NaN);
    if (n >= 1) {
      psar[0] = bars[0]!.l;
      dir[0] = 1;
    }
    if (n < 2) return { values: { psar: clean(psar), direction: clean(dir) } };
    let up = bars[1]!.c >= bars[0]!.c;
    let af = step;
    let ep = up ? Math.max(bars[0]!.h, bars[1]!.h) : Math.min(bars[0]!.l, bars[1]!.l);
    let sar = up ? bars[0]!.l : bars[0]!.h;
    for (let i = 1; i < n; i++) {
      const b = bars[i]!;
      const prev = bars[i - 1]!;
      sar = sar + af * (ep - sar);
      if (up) {
        sar = Math.min(sar, prev.l, i >= 2 ? bars[i - 2]!.l : prev.l);
        if (b.l < sar) {
          up = false;
          sar = ep;
          ep = b.l;
          af = step;
        } else if (b.h > ep) {
          ep = b.h;
          af = Math.min(maxAf, af + step);
        }
      } else {
        sar = Math.max(sar, prev.h, i >= 2 ? bars[i - 2]!.h : prev.h);
        if (b.h > sar) {
          up = true;
          sar = ep;
          ep = b.h;
          af = step;
        } else if (b.l < ep) {
          ep = b.l;
          af = Math.min(maxAf, af + step);
        }
      }
      psar[i] = sar;
      dir[i] = up ? 1 : -1;
    }
    return { values: { psar: clean(psar), direction: clean(dir) } };
  },
});

/* 9. SuperTrend */
const supertrendDef = defineIndicator({
  id: "supertrend",
  name: "SuperTrend",
  pane: "overlay",
  defaults: { atrPeriod: 10, mult: 3 },
  outputs: ["supertrend", "direction"],
  format: "price",
  description: "ATR(10) ± 3 × multiplier trailing stop; direction 1 = up, -1 = down.",
  warmup: (p) => resolvedNumber(p, "atrPeriod", 10) + 1,
  state: (v) => {
    if (v.direction == null) return "warming_up";
    return v.direction > 0 ? "bullish" : "bearish";
  },
  compute(bars, params) {
    const p = resolve(this.defaults, params);
    const atrPeriod = resolvedNumber(p, "atrPeriod", 10);
    const mult = resolvedNumber(p, "mult", 3);
    const n = bars.length;
    const high = bars.map((b) => b.h);
    const low = bars.map((b) => b.l);
    const close = bars.map((b) => b.c);
    const atr = rma(trueRange(high, low, close), atrPeriod);
    const st = new Array<number>(n).fill(NaN);
    const dir = new Array<number>(n).fill(NaN);
    let finalUpper = NaN;
    let finalLower = NaN;
    let trend = 1;
    let seeded = false;
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(atr[i]!)) continue;
      const hl2 = (high[i]! + low[i]!) / 2;
      const basicUpper = hl2 + mult * atr[i]!;
      const basicLower = hl2 - mult * atr[i]!;
      if (!seeded) {
        finalUpper = basicUpper;
        finalLower = basicLower;
        trend = close[i]! >= hl2 ? 1 : -1;
        seeded = true;
      } else {
        const prevClose = close[i - 1]!;
        const nextUpper = basicUpper < finalUpper || prevClose > finalUpper ? basicUpper : finalUpper;
        const nextLower = basicLower > finalLower || prevClose < finalLower ? basicLower : finalLower;
        const prevTrend = trend;
        if (prevTrend === 1) trend = close[i]! < nextLower ? -1 : 1;
        else trend = close[i]! > nextUpper ? 1 : -1;
        finalUpper = nextUpper;
        finalLower = nextLower;
      }
      st[i] = trend === 1 ? finalLower : finalUpper;
      dir[i] = trend;
    }
    return { values: { supertrend: clean(st), direction: clean(dir) } };
  },
});

/* 10. Volume Profile */
const VALUE_AREA_PCT = 0.7;

function remapVolumes(vols: number[], oldLo: number, oldHi: number, newLo: number, newHi: number, rows: number): number[] {
  const out = new Array<number>(rows).fill(0);
  const oldSpan = oldHi - oldLo;
  const newSpan = newHi - newLo;
  if (oldSpan <= 0 || newSpan <= 0) return out;
  const oldBin = oldSpan / rows;
  const newBin = newSpan / rows;
  for (let r = 0; r < rows; r++) {
    const v = vols[r]!;
    if (v <= 0) continue;
    const a = oldLo + r * oldBin;
    const b = a + oldBin;
    for (let n = 0; n < rows; n++) {
      const c = newLo + n * newBin;
      const d = c + newBin;
      const overlap = Math.max(0, Math.min(b, d) - Math.max(a, c));
      if (overlap > 0) out[n] = out[n]! + (v * overlap) / oldBin;
    }
  }
  return out;
}

function profileLevels(lo: number, hi: number, vols: number[], rows: number, valueAreaPct: number): { poc: number; vah: number; val: number } {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { poc: NaN, vah: NaN, val: NaN };
  if (hi <= lo) return { poc: lo, vah: lo, val: lo };
  const binSize = (hi - lo) / rows;
  let pocIdx = 0;
  let total = 0;
  for (let r = 0; r < rows; r++) {
    total += vols[r]!;
    if (vols[r]! > vols[pocIdx]!) pocIdx = r;
  }
  if (total <= 0) return { poc: lo + (pocIdx + 0.5) * binSize, vah: hi, val: lo };
  const target = total * valueAreaPct;
  let covered = vols[pocIdx]!;
  let loIdx = pocIdx;
  let hiIdx = pocIdx;
  while (covered < target && (loIdx > 0 || hiIdx < rows - 1)) {
    const up = hiIdx < rows - 1 ? vols[hiIdx + 1]! : -1;
    const dn = loIdx > 0 ? vols[loIdx - 1]! : -1;
    if (up >= dn) {
      hiIdx++;
      covered += vols[hiIdx]!;
    } else {
      loIdx--;
      covered += vols[loIdx]!;
    }
  }
  return { poc: lo + (pocIdx + 0.5) * binSize, vah: lo + (hiIdx + 1) * binSize, val: lo + loIdx * binSize };
}

const volumeProfileDef = defineIndicator({
  id: "volprofile",
  name: "Volume Profile",
  pane: "overlay",
  defaults: { rows: 24, valueAreaPct: VALUE_AREA_PCT },
  outputs: ["poc", "vah", "val"],
  format: "price",
  description: "Session volume-by-price profile with point of control (POC) and 70% value area (VAH/VAL).",
  warmup: () => 1,
  state: () => "neutral",
  compute(bars, params, ctx) {
    const p = resolve(this.defaults, params);
    const rows = Math.max(4, Math.round(resolvedNumber(p, "rows", 24)));
    const valueAreaPct = Math.min(1, Math.max(0.1, resolvedNumber(p, "valueAreaPct", VALUE_AREA_PCT)));
    const tz = ctx?.timezone ?? "UTC";
    const n = bars.length;
    const poc = new Array<number>(n).fill(NaN);
    const vah = new Array<number>(n).fill(NaN);
    const val = new Array<number>(n).fill(NaN);
    let key = "";
    let lo = NaN;
    let hi = NaN;
    let vols = new Array<number>(rows).fill(0);
    const addBar = (b: OhlcvBar) => {
      if (hi <= lo) {
        vols[0] = vols[0]! + Math.max(0, b.v);
        return;
      }
      const tp = (b.h + b.l + b.c) / 3;
      const binSize = (hi - lo) / rows;
      let idx = Math.floor((tp - lo) / binSize);
      if (idx < 0) idx = 0;
      if (idx >= rows) idx = rows - 1;
      vols[idx] = vols[idx]! + Math.max(0, b.v);
    };
    for (let i = 0; i < n; i++) {
      const b = bars[i]!;
      const k = sessionDateKey(b.t, tz);
      if (k !== key) {
        key = k;
        lo = b.l;
        hi = b.h;
        vols = new Array<number>(rows).fill(0);
        addBar(b);
      } else {
        const nLo = Math.min(lo, b.l);
        const nHi = Math.max(hi, b.h);
        if (nLo !== lo || nHi !== hi) {
          const remapped = hi > lo ? remapVolumes(vols, lo, hi, nLo, nHi, rows) : (() => {
            const out = new Array<number>(rows).fill(0);
            out[0] = vols[0]!;
            return out;
          })();
          lo = nLo;
          hi = nHi;
          vols = remapped;
        }
        addBar(b);
      }
      const lv = profileLevels(lo, hi, vols, rows, valueAreaPct);
      poc[i] = lv.poc;
      vah[i] = lv.vah;
      val[i] = lv.val;
    }
    const binSize = hi > lo ? (hi - lo) / rows : 0;
    const histogram = Array.from({ length: rows }, (_, r) => ({
      low: Number.isFinite(lo) ? lo + r * binSize : 0,
      high: Number.isFinite(lo) ? lo + (r + 1) * binSize : 0,
      volume: vols[r] ?? 0,
    }));
    return {
      values: { poc: clean(poc), vah: clean(vah), val: clean(val) },
      meta: { histogram: Number.isFinite(lo) ? histogram : [], session: key, rows },
    };
  },
});

/* 11. Pivot Points (Classic) */
const pivotsDef = defineIndicator({
  id: "pivots",
  name: "Pivot Points (Classic)",
  pane: "overlay",
  defaults: {},
  outputs: ["p", "r1", "r2", "r3", "s1", "s2", "s3"],
  format: "price",
  description: "Classic floor pivots computed from the prior session's high, low, and close; previous session repeats across the current session.",
  warmup: () => 2,
  keyOf: () => "pivots",
  state: () => "neutral",
  compute(bars, params, ctx) {
    const tz = ctx?.timezone ?? "UTC";
    const n = bars.length;
    const keys = bars.map((b) => sessionDateKey(b.t, tz));
    const sessions: Array<{ key: string; h: number; l: number; c: number }> = [];
    for (let i = 0; i < n; i++) {
      const k = keys[i]!;
      const b = bars[i]!;
      const s = sessions[sessions.length - 1];
      if (!s || s.key !== k) sessions.push({ key: k, h: b.h, l: b.l, c: b.c });
      else {
        s.h = Math.max(s.h, b.h);
        s.l = Math.min(s.l, b.l);
        s.c = b.c;
      }
    }
    const byKey = new Map<string, { h: number; l: number; c: number }>();
    for (const s of sessions) byKey.set(s.key, { h: s.h, l: s.l, c: s.c });
    const sessionIdx = new Map<string, number>();
    sessions.forEach((s, idx) => sessionIdx.set(s.key, idx));
    const out: Record<string, number[]> = {
      p: new Array(n).fill(NaN),
      r1: new Array(n).fill(NaN),
      r2: new Array(n).fill(NaN),
      r3: new Array(n).fill(NaN),
      s1: new Array(n).fill(NaN),
      s2: new Array(n).fill(NaN),
      s3: new Array(n).fill(NaN),
    };
    for (let i = 0; i < n; i++) {
      const idx = sessionIdx.get(keys[i]!)!;
      if (idx < 1) continue;
      const prev = sessions[idx - 1]!;
      const P = (prev.h + prev.l + prev.c) / 3;
      out.p![i] = P;
      out.r1![i] = 2 * P - prev.l;
      out.s1![i] = 2 * P - prev.h;
      out.r2![i] = P + (prev.h - prev.l);
      out.s2![i] = P - (prev.h - prev.l);
      out.r3![i] = prev.h + 2 * (P - prev.l);
      out.s3![i] = prev.l - 2 * (prev.h - P);
    }
    return { values: Object.fromEntries(Object.entries(out).map(([k, v]) => [k, clean(v)])) };
  },
});

/* 12. Volume */
const volumeDef = defineIndicator({
  id: "volume",
  name: "Volume",
  pane: "oscillator",
  defaults: { maPeriod: 20 },
  outputs: ["volume", "volumeMa"],
  format: "volume",
  description: "Bar volume with optional volume moving average.",
  warmup: () => 1,
  state: () => "neutral",
  compute(bars, params) {
    const maPeriod = resolvedNumber(resolve(this.defaults, params), "maPeriod", 20);
    const vols = bars.map((b) => b.v);
    return { values: { volume: clean(vols), volumeMa: clean(sma(vols, maPeriod)) } };
  },
});

/* 13. RSI */
function rsiArray(closes: number[], period: number): number[] {
  const n = closes.length;
  const gains = new Array<number>(n).fill(NaN);
  const losses = new Array<number>(n).fill(NaN);
  for (let i = 1; i < n; i++) {
    const d = closes[i]! - closes[i - 1]!;
    gains[i] = d > 0 ? d : 0;
    losses[i] = d < 0 ? -d : 0;
  }
  const ag = rma(gains, period);
  const al = rma(losses, period);
  const out = new Array<number>(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(ag[i]!) || !Number.isFinite(al[i]!)) continue;
    if (al[i] === 0) out[i] = ag[i] === 0 ? 50 : 100;
    else out[i] = 100 - 100 / (1 + ag[i]! / al[i]!);
  }
  return out;
}

const rsiDef = defineIndicator({
  id: "rsi",
  name: "Relative Strength Index",
  pane: "oscillator",
  defaults: { period: 14 },
  outputs: ["rsi"],
  format: "ratio",
  levels: [30, 70],
  description: "Wilder's RSI with 30/70 levels.",
  warmup: (p) => resolvedNumber(p, "period", 14) + 1,
  state: (v) => {
    if (v.rsi == null) return "warming_up";
    if (v.rsi >= 70) return "overbought";
    if (v.rsi <= 30) return "oversold";
    if (v.rsi > 55) return "bullish";
    if (v.rsi < 45) return "bearish";
    return "neutral";
  },
  compute(bars, params) {
    const period = resolvedNumber(resolve(this.defaults, params), "period", 14);
    return { values: { rsi: clean(rsiArray(bars.map((b) => b.c), period)) } };
  },
});

/* 14. MACD */
const macdDef = defineIndicator({
  id: "macd",
  name: "MACD",
  pane: "oscillator",
  defaults: { fast: 12, slow: 26, signal: 9 },
  outputs: ["macd", "signal", "histogram"],
  format: "price",
  levels: [0],
  description: "EMA(fast) − EMA(slow), signal EMA, and histogram.",
  warmup: (p) => resolvedNumber(p, "slow", 26) + resolvedNumber(p, "signal", 9) - 1,
  state: (v) => {
    if (v.macd == null || v.signal == null) return "warming_up";
    if (v.histogram != null && v.histogram > 0) return "bullish";
    if (v.histogram != null && v.histogram < 0) return "bearish";
    return "neutral";
  },
  compute(bars, params) {
    const p = resolve(this.defaults, params);
    const fast = resolvedNumber(p, "fast", 12);
    const slow = resolvedNumber(p, "slow", 26);
    const sigP = resolvedNumber(p, "signal", 9);
    const closes = bars.map((b) => b.c);
    const ef = ema(closes, fast);
    const es = ema(closes, slow);
    const n = bars.length;
    const macd = new Array<number>(n).fill(NaN);
    for (let i = 0; i < n; i++) if (Number.isFinite(ef[i]!) && Number.isFinite(es[i]!)) macd[i] = ef[i]! - es[i]!;
    const signal = ema(macd, sigP);
    const hist = macd.map((m, i) => (Number.isFinite(m) && Number.isFinite(signal[i]!) ? m - signal[i]! : NaN));
    return { values: { macd: clean(macd), signal: clean(signal), histogram: clean(hist) } };
  },
});

/* 15. Stochastic */
const stochDef = defineIndicator({
  id: "stoch",
  name: "Stochastic Oscillator",
  pane: "oscillator",
  defaults: { kPeriod: 14, kSmooth: 3, dSmooth: 3 },
  outputs: ["k", "d"],
  format: "ratio",
  levels: [20, 80],
  description: "Slow stochastic %K (smoothed) and %D, 20/80 levels.",
  warmup: (p) => resolvedNumber(p, "kPeriod", 14) + resolvedNumber(p, "kSmooth", 3) + resolvedNumber(p, "dSmooth", 3) - 2,
  state: (v) => {
    if (v.k == null) return "warming_up";
    if (v.k >= 80) return "overbought";
    if (v.k <= 20) return "oversold";
    return "neutral";
  },
  compute(bars, params) {
    const p = resolve(this.defaults, params);
    const kP = resolvedNumber(p, "kPeriod", 14);
    const kS = resolvedNumber(p, "kSmooth", 3);
    const dS = resolvedNumber(p, "dSmooth", 3);
    const n = bars.length;
    const closes = bars.map((b) => b.c);
    const hh = highest(bars.map((b) => b.h), kP);
    const ll = lowest(bars.map((b) => b.l), kP);
    const raw = new Array<number>(n).fill(NaN);
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(hh[i]!) || !Number.isFinite(ll[i]!)) continue;
      const range = hh[i]! - ll[i]!;
      raw[i] = range > 0 ? ((closes[i]! - ll[i]!) / range) * 100 : 50;
    }
    const k = sma(raw, kS);
    const d = sma(k, dS);
    return { values: { k: clean(k), d: clean(d) } };
  },
});

/* 16. ATR */
const atrDef = defineIndicator({
  id: "atr",
  name: "Average True Range",
  pane: "oscillator",
  defaults: { period: 14 },
  outputs: ["atr", "atrPct"],
  format: "ratio",
  description: "Wilder's ATR and ATR as a percentage of close.",
  warmup: (p) => resolvedNumber(p, "period", 14),
  state: (v) => (v.atr == null ? "warming_up" : "neutral"),
  compute(bars, params) {
    const period = resolvedNumber(resolve(this.defaults, params), "period", 14);
    const high = bars.map((b) => b.h);
    const low = bars.map((b) => b.l);
    const closes = bars.map((b) => b.c);
    const atr = rma(trueRange(high, low, closes), period);
    const atrPct = atr.map((a, i) => (Number.isFinite(a) && closes[i]! > 0 ? (a / closes[i]!) * 100 : NaN));
    return { values: { atr: clean(atr), atrPct: clean(atrPct) } };
  },
});

/* 17. ADX */
const adxDef = defineIndicator({
  id: "adx",
  name: "ADX",
  pane: "oscillator",
  defaults: { period: 14 },
  outputs: ["adx", "plusDi", "minusDi"],
  format: "ratio",
  levels: [25],
  description: "Wilder's ADX with +DI/−DI; ADX ≥ 25 suggests a developing trend.",
  warmup: (p) => resolvedNumber(p, "period", 14) * 2,
  state: (v) => {
    if (v.adx == null) return "warming_up";
    if (v.plusDi != null && v.minusDi != null) {
      if (v.adx >= 25) return v.plusDi > v.minusDi ? "bullish" : "bearish";
    }
    return "neutral";
  },
  compute(bars, params) {
    const period = resolvedNumber(resolve(this.defaults, params), "period", 14);
    const n = bars.length;
    const high = bars.map((b) => b.h);
    const low = bars.map((b) => b.l);
    const closes = bars.map((b) => b.c);
    const tr = trueRange(high, low, closes);
    const atr = rma(tr, period);
    const plusDm = new Array<number>(n).fill(NaN);
    const minusDm = new Array<number>(n).fill(NaN);
    for (let i = 1; i < n; i++) {
      const upMove = high[i]! - high[i - 1]!;
      const downMove = low[i - 1]! - low[i]!;
      plusDm[i] = upMove > downMove && upMove > 0 ? upMove : 0;
      minusDm[i] = downMove > upMove && downMove > 0 ? downMove : 0;
    }
    const plusS = rma(plusDm, period);
    const minusS = rma(minusDm, period);
    const plusDi = new Array<number>(n).fill(NaN);
    const minusDi = new Array<number>(n).fill(NaN);
    const dx = new Array<number>(n).fill(NaN);
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(atr[i]!) || atr[i] === 0) continue;
      if (!Number.isFinite(plusS[i]!) || !Number.isFinite(minusS[i]!)) continue;
      plusDi[i] = (100 * plusS[i]!) / atr[i]!;
      minusDi[i] = (100 * minusS[i]!) / atr[i]!;
      const sum = plusDi[i]! + minusDi[i]!;
      dx[i] = sum > 0 ? (100 * Math.abs(plusDi[i]! - minusDi[i]!)) / sum : 0;
    }
    const adx = rma(dx, period);
    return { values: { adx: clean(adx), plusDi: clean(plusDi), minusDi: clean(minusDi) } };
  },
});

/* 18. OBV */
const obvDef = defineIndicator({
  id: "obv",
  name: "On-Balance Volume",
  pane: "oscillator",
  defaults: {},
  outputs: ["obv"],
  format: "volume",
  description: "Cumulative volume signed by close direction.",
  warmup: () => 1,
  keyOf: () => "obv",
  state: (v, prev) => {
    if (v.obv == null) return "warming_up";
    if (prev?.obv != null) return v.obv > prev.obv ? "bullish" : v.obv < prev.obv ? "bearish" : "neutral";
    return "neutral";
  },
  compute(bars) {
    const n = bars.length;
    const out = new Array<number>(n).fill(NaN);
    let acc = 0;
    for (let i = 0; i < n; i++) {
      if (i === 0) out[i] = 0;
      else {
        const diff = bars[i]!.c - bars[i - 1]!.c;
        if (diff > 0) acc += bars[i]!.v;
        else if (diff < 0) acc -= bars[i]!.v;
        out[i] = acc;
      }
    }
    return { values: { obv: clean(out) } };
  },
});

/* 19. MFI */
const mfiDef = defineIndicator({
  id: "mfi",
  name: "Money Flow Index",
  pane: "oscillator",
  defaults: { period: 14 },
  outputs: ["mfi"],
  format: "ratio",
  levels: [20, 80],
  description: "Volume-weighted RSI using typical price money flow, 20/80 levels.",
  warmup: (p) => resolvedNumber(p, "period", 14) + 1,
  state: (v) => {
    if (v.mfi == null) return "warming_up";
    if (v.mfi >= 80) return "overbought";
    if (v.mfi <= 20) return "oversold";
    return "neutral";
  },
  compute(bars, params) {
    const period = resolvedNumber(resolve(this.defaults, params), "period", 14);
    const n = bars.length;
    const tp = bars.map((b) => (b.h + b.l + b.c) / 3);
    const pos = new Array<number>(n).fill(0);
    const neg = new Array<number>(n).fill(0);
    for (let i = 1; i < n; i++) {
      const flow = tp[i]! * Math.max(0, bars[i]!.v);
      if (tp[i]! > tp[i - 1]!) pos[i] = flow;
      else if (tp[i]! < tp[i - 1]!) neg[i] = flow;
    }
    const out = new Array<number>(n).fill(NaN);
    for (let i = period; i < n; i++) {
      let pSum = 0;
      let nSum = 0;
      for (let j = i - period + 1; j <= i; j++) {
        pSum += pos[j]!;
        nSum += neg[j]!;
      }
      const total = pSum + nSum;
      out[i] = total > 0 ? (100 * pSum) / total : 50;
    }
    return { values: { mfi: clean(out) } };
  },
});

/* 20. CCI */
const cciDef = defineIndicator({
  id: "cci",
  name: "Commodity Channel Index",
  pane: "oscillator",
  defaults: { period: 20 },
  outputs: ["cci"],
  format: "ratio",
  levels: [-100, 100],
  description: "(TP − SMA(TP)) / (0.015 × mean deviation), ±100 levels.",
  warmup: (p) => resolvedNumber(p, "period", 20),
  state: (v) => {
    if (v.cci == null) return "warming_up";
    if (v.cci >= 100) return "overbought";
    if (v.cci <= -100) return "oversold";
    return "neutral";
  },
  compute(bars, params) {
    const period = resolvedNumber(resolve(this.defaults, params), "period", 20);
    const tp = bars.map((b) => (b.h + b.l + b.c) / 3);
    const mean = sma(tp, period);
    const n = bars.length;
    const out = new Array<number>(n).fill(NaN);
    for (let i = period - 1; i < n; i++) {
      if (!Number.isFinite(mean[i]!)) continue;
      let dev = 0;
      for (let j = i - period + 1; j <= i; j++) dev += Math.abs(tp[j]! - mean[i]!);
      dev /= period;
      out[i] = dev > 0 ? (tp[i]! - mean[i]!) / (0.015 * dev) : 0;
    }
    return { values: { cci: clean(out) } };
  },
});

/* 21. Williams %R */
const willrDef = defineIndicator({
  id: "willr",
  name: "Williams %R",
  pane: "oscillator",
  defaults: { period: 14 },
  outputs: ["willr"],
  format: "ratio",
  levels: [-80, -20],
  description: "-100 × (HH − close) / (HH − LL), -20/-80 levels.",
  warmup: (p) => resolvedNumber(p, "period", 14),
  state: (v) => {
    if (v.willr == null) return "warming_up";
    if (v.willr >= -20) return "overbought";
    if (v.willr <= -80) return "oversold";
    return "neutral";
  },
  compute(bars, params) {
    const period = resolvedNumber(resolve(this.defaults, params), "period", 14);
    const n = bars.length;
    const hh = highest(bars.map((b) => b.h), period);
    const ll = lowest(bars.map((b) => b.l), period);
    const out = new Array<number>(n).fill(NaN);
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(hh[i]!) || !Number.isFinite(ll[i]!)) continue;
      const range = hh[i]! - ll[i]!;
      out[i] = range > 0 ? (-100 * (hh[i]! - bars[i]!.c)) / range : -50;
    }
    return { values: { willr: clean(out) } };
  },
});

/* 22. ROC */
const rocDef = defineIndicator({
  id: "roc",
  name: "Rate of Change",
  pane: "oscillator",
  defaults: { period: 12 },
  outputs: ["roc"],
  format: "percent",
  levels: [0],
  description: "100 × (close − close N bars ago) / close N bars ago.",
  warmup: (p) => resolvedNumber(p, "period", 12) + 1,
  state: (v) => {
    if (v.roc == null) return "warming_up";
    return v.roc > 0 ? "bullish" : v.roc < 0 ? "bearish" : "neutral";
  },
  compute(bars, params) {
    const period = resolvedNumber(resolve(this.defaults, params), "period", 12);
    const closes = bars.map((b) => b.c);
    const n = bars.length;
    const out = new Array<number>(n).fill(NaN);
    for (let i = period; i < n; i++) {
      const prev = closes[i - period]!;
      if (prev !== 0) out[i] = ((closes[i]! - prev) / prev) * 100;
    }
    return { values: { roc: clean(out) } };
  },
});

/* 23. CMF */
const cmfDef = defineIndicator({
  id: "cmf",
  name: "Chaikin Money Flow",
  pane: "oscillator",
  defaults: { period: 20 },
  outputs: ["cmf"],
  format: "ratio",
  levels: [0],
  description: "Volume-weighted money flow multiplier over N bars.",
  warmup: (p) => resolvedNumber(p, "period", 20),
  state: (v) => {
    if (v.cmf == null) return "warming_up";
    return v.cmf > 0 ? "bullish" : v.cmf < 0 ? "bearish" : "neutral";
  },
  compute(bars, params) {
    const period = resolvedNumber(resolve(this.defaults, params), "period", 20);
    const n = bars.length;
    const mfv = bars.map((b) => {
      const range = b.h - b.l;
      if (range <= 0) return 0;
      return (((b.c - b.l) - (b.h - b.c)) / range) * Math.max(0, b.v);
    });
    const vol = bars.map((b) => Math.max(0, b.v));
    const sumMfv = rollingSum(mfv, period);
    const sumVol = rollingSum(vol, period);
    const out = new Array<number>(n).fill(NaN);
    for (let i = 0; i < n; i++) {
      if (Number.isFinite(sumMfv[i]!) && Number.isFinite(sumVol[i]!) && sumVol[i]! > 0) out[i] = sumMfv[i]! / sumVol[i]!;
    }
    return { values: { cmf: clean(out) } };
  },
});

/* 24. Awesome Oscillator */
const aoDef = defineIndicator({
  id: "ao",
  name: "Awesome Oscillator",
  pane: "oscillator",
  defaults: { fast: 5, slow: 34 },
  outputs: ["ao"],
  format: "price",
  levels: [0],
  description: "SMA(5) of median price (H+L)/2 minus SMA(34) of median price.",
  warmup: (p) => resolvedNumber(p, "slow", 34),
  state: (v) => {
    if (v.ao == null) return "warming_up";
    return v.ao > 0 ? "bullish" : v.ao < 0 ? "bearish" : "neutral";
  },
  compute(bars, params) {
    const p = resolve(this.defaults, params);
    const fast = resolvedNumber(p, "fast", 5);
    const slow = resolvedNumber(p, "slow", 34);
    const med = bars.map((b) => (b.h + b.l) / 2);
    const sF = sma(med, fast);
    const sS = sma(med, slow);
    const out = sF.map((f, i) => (Number.isFinite(f) && Number.isFinite(sS[i]!) ? f - sS[i]! : NaN));
    return { values: { ao: clean(out) } };
  },
});

export const ALL_INDICATORS: IndicatorDef[] = [
  smaDef,
  emaDef,
  vwapDef,
  bollingerDef,
  keltnerDef,
  donchianDef,
  ichimokuDef,
  psarDef,
  supertrendDef,
  volumeProfileDef,
  pivotsDef,
  volumeDef,
  rsiDef,
  macdDef,
  stochDef,
  atrDef,
  adxDef,
  obvDef,
  mfiDef,
  cciDef,
  willrDef,
  rocDef,
  cmfDef,
  aoDef,
];

export { pct };
