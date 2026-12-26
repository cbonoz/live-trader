/** Shared numeric kernels for the indicator library. Internally NaN = "not yet available". */

export type Maybe = number | null;

export function clean(values: number[]): Maybe[] {
  return values.map((x) => (Number.isFinite(x) ? x : null));
}

export function add(a: number, b: number): number {
  return a + b;
}

export function sma(values: number[], period: number): number[] {
  const n = values.length;
  const out = new Array<number>(n).fill(NaN);
  if (period <= 0) return out;
  let sum = 0;
  let valid = 0;
  for (let i = 0; i < n; i++) {
    const v = values[i]!;
    if (!Number.isFinite(v)) {
      sum = 0;
      valid = 0;
      continue;
    }
    sum += v;
    valid++;
    if (valid > period) {
      sum -= values[i - period]!;
      valid = period;
    }
    if (valid === period) out[i] = sum / period;
  }
  return out;
}

/** Standard EMA seeded with the SMA of the first `period` valid contiguous values. */
export function ema(values: number[], period: number): number[] {
  const n = values.length;
  const out = new Array<number>(n).fill(NaN);
  if (period <= 0) return out;
  const k = 2 / (period + 1);
  let count = 0;
  let seedSum = 0;
  let prev = NaN;
  for (let i = 0; i < n; i++) {
    const v = values[i]!;
    if (!Number.isFinite(v)) {
      count = 0;
      seedSum = 0;
      prev = NaN;
      continue;
    }
    if (!Number.isFinite(prev)) {
      seedSum += v;
      count++;
      if (count === period) {
        prev = seedSum / period;
        out[i] = prev;
      }
    } else {
      prev = v * k + prev * (1 - k);
      out[i] = prev;
    }
  }
  return out;
}

/** Wilder's smoothing (RMA): alpha = 1/period, seeded with the SMA of the first `period` valid values. */
export function rma(values: number[], period: number): number[] {
  const n = values.length;
  const out = new Array<number>(n).fill(NaN);
  if (period <= 0) return out;
  let count = 0;
  let seedSum = 0;
  let prev = NaN;
  for (let i = 0; i < n; i++) {
    const v = values[i]!;
    if (!Number.isFinite(v)) {
      count = 0;
      seedSum = 0;
      prev = NaN;
      continue;
    }
    if (!Number.isFinite(prev)) {
      seedSum += v;
      count++;
      if (count === period) {
        prev = seedSum / period;
        out[i] = prev;
      }
    } else {
      prev = (prev * (period - 1) + v) / period;
      out[i] = prev;
    }
  }
  return out;
}

/** Rolling population standard deviation. */
export function stdev(values: number[], period: number): number[] {
  const n = values.length;
  const out = new Array<number>(n).fill(NaN);
  for (let i = period - 1; i < n; i++) {
    let sum = 0;
    let ok = true;
    for (let j = i - period + 1; j <= i; j++) {
      const v = values[j]!;
      if (!Number.isFinite(v)) {
        ok = false;
        break;
      }
      sum += v;
    }
    if (!ok) continue;
    const mean = sum / period;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const d = values[j]! - mean;
      sq += d * d;
    }
    out[i] = Math.sqrt(sq / period);
  }
  return out;
}

export function highest(values: number[], period: number): number[] {
  const n = values.length;
  const out = new Array<number>(n).fill(NaN);
  for (let i = period - 1; i < n; i++) {
    let m = -Infinity;
    let ok = true;
    for (let j = i - period + 1; j <= i; j++) {
      const v = values[j]!;
      if (!Number.isFinite(v)) {
        ok = false;
        break;
      }
      if (v > m) m = v;
    }
    if (ok) out[i] = m;
  }
  return out;
}

export function lowest(values: number[], period: number): number[] {
  const n = values.length;
  const out = new Array<number>(n).fill(NaN);
  for (let i = period - 1; i < n; i++) {
    let m = Infinity;
    let ok = true;
    for (let j = i - period + 1; j <= i; j++) {
      const v = values[j]!;
      if (!Number.isFinite(v)) {
        ok = false;
        break;
      }
      if (v < m) m = v;
    }
    if (ok) out[i] = m;
  }
  return out;
}

export function trueRange(high: number[], low: number[], close: number[]): number[] {
  const n = close.length;
  const out = new Array<number>(n).fill(NaN);
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(high[i]!) || !Number.isFinite(low[i]!) || !Number.isFinite(close[i]!)) continue;
    if (i === 0 || !Number.isFinite(close[i - 1]!)) {
      out[i] = high[i]! - low[i]!;
    } else {
      const pc = close[i - 1]!;
      out[i] = Math.max(high[i]! - low[i]!, Math.abs(high[i]! - pc), Math.abs(low[i]! - pc));
    }
  }
  return out;
}

/** Rolling sum over the previous `period` values (inclusive of current). */
export function rollingSum(values: number[], period: number): number[] {
  const n = values.length;
  const out = new Array<number>(n).fill(NaN);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    sum += values[i]!;
    if (i >= period) sum -= values[i - period]!;
    if (i >= period - 1) out[i] = sum;
  }
  return out;
}

export function quantile(sortedAscending: number[], q: number): number {
  if (sortedAscending.length === 0) return NaN;
  if (sortedAscending.length === 1) return sortedAscending[0]!;
  const pos = (sortedAscending.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const frac = pos - lo;
  return sortedAscending[lo]! * (1 - frac) + sortedAscending[hi]! * frac;
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();
const sessionDateCache = new Map<string, string>();

/** Stable session date key (YYYY-MM-DD) in the supplied IANA timezone. Cached: Intl formatting is hot. */
export function sessionDateKey(ts: number, timeZone: string): string {
  const cacheKey = `${timeZone}|${ts}`;
  const cached = sessionDateCache.get(cacheKey);
  if (cached !== undefined) return cached;
  let fmt = dtfCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    dtfCache.set(timeZone, fmt);
  }
  const val = fmt.format(new Date(ts));
  if (sessionDateCache.size > 100_000) sessionDateCache.clear();
  sessionDateCache.set(cacheKey, val);
  return val;
}

export function resolvedNumber(params: Record<string, unknown>, key: string, fallback: number): number {
  const v = params[key];
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

export function resolvedBool(params: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const v = params[key];
  return typeof v === "boolean" ? v : fallback;
}
