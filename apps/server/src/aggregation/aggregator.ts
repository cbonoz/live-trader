import { INTERVAL_MS } from "@livetrader/contracts";
import type { AssetClass, Bar, Interval, Quote, Session } from "@livetrader/contracts";
import { dateKeyInTz, getCalendarDay, sessionBounds } from "../calendar/marketCalendar";
import type { TradeTick } from "../marketdata/types";

export interface AggregatorConfig {
  instrumentId: string;
  assetClass: AssetClass;
  timezone: string;
}

export type AggregatorEvent =
  | { type: "bar_update"; bar: Bar }
  | { type: "bar_close"; bar: Bar }
  | { type: "bar_correction"; bar: Bar; reason: string };

export interface AggregatorQuoteState {
  instrumentId: string;
  ts: number;
  last: number;
  bid?: number;
  ask?: number;
  bidSize?: number;
  askSize?: number;
  open: number;
  high: number;
  low: number;
  prevClose: number;
  volume: number;
  change: number;
  changePct: number;
  sessionDate: string;
  hasLiveTrade: boolean;
}

export interface QuoteTickInput {
  ts: number;
  last?: number;
  bid?: number;
  ask?: number;
  bidSize?: number;
  askSize?: number;
}

const WATERMARK_MS = 2000;

/** Session-anchored bucket start for an interval. Equities: anchored at 09:30 ET; crypto: UTC alignment. */
export function bucketStart(ts: number, interval: Interval, assetClass: AssetClass, timezone: string): number {
  if (assetClass === "crypto_spot") {
    const step = INTERVAL_MS[interval];
    return Math.floor(ts / step) * step;
  }
  const date = dateKeyInTz(ts, timezone);
  const day = getCalendarDay(date);
  if (interval === "1d") {
    if (!day.isTradingDay) return ts - (ts % 86_400_000);
    return sessionBounds(date, timezone).open;
  }
  if (!day.isTradingDay) return Math.floor(ts / INTERVAL_MS[interval]) * INTERVAL_MS[interval];
  const b = sessionBounds(date, timezone);
  const step = INTERVAL_MS[interval];
  // Bars outside regular hours are bucketed from the regular open so RTH bars line up.
  return b.open + Math.floor((ts - b.open) / step) * step;
}

/** Pure rollup of 1m bars into a higher interval (session-aware). Input may include a forming bar. */
export function rollupBars(bars1m: Bar[], interval: Interval, assetClass: AssetClass, timezone: string): Bar[] {
  if (interval === "1m") return bars1m.map((b) => ({ ...b }));
  const sorted = [...bars1m].sort((a, b) => a.t - b.t);
  const out: Bar[] = [];
  for (const b of sorted) {
    const t = bucketStart(b.t, interval, assetClass, timezone);
    const last = out[out.length - 1];
    if (last && last.t === t) {
      last.h = Math.max(last.h, b.h);
      last.l = Math.min(last.l, b.l);
      last.c = b.c;
      last.v += b.v;
      last.isClosed = last.isClosed && b.isClosed;
    } else {
      out.push({
        instrumentId: b.instrumentId,
        interval,
        t,
        o: b.o,
        h: b.h,
        l: b.l,
        c: b.c,
        v: b.v,
        session: b.session,
        isClosed: b.isClosed,
      });
    }
  }
  return out;
}

/** Missing 1m buckets within each regular session present in the sorted closed bars. */
export function detectGaps(closedBars: Bar[], assetClass: AssetClass, timezone: string): number[] {
  if (closedBars.length < 2) return [];
  const sorted = [...closedBars].sort((a, b) => a.t - b.t);
  const gaps: number[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!.t;
    const cur = sorted[i]!.t;
    if (cur - prev <= 60_000) continue;
    if (assetClass === "crypto_spot") {
      for (let t = prev + 60_000; t < cur; t += 60_000) gaps.push(t);
      continue;
    }
    // Overnight / weekend gaps between sessions are not data gaps.
    if (dateKeyInTz(prev, timezone) !== dateKeyInTz(cur, timezone)) continue;
    const day = getCalendarDay(dateKeyInTz(cur, timezone));
    if (!day.isTradingDay) continue;
    const close = sessionBounds(dateKeyInTz(cur, timezone), timezone).close;
    for (let t = prev + 60_000; t < cur && t < close; t += 60_000) gaps.push(t);
  }
  return gaps;
}

/**
 * Tick-driven 1-minute bar aggregator + quote state for a single instrument.
 * Idempotent under duplicate/out-of-order trades within the late watermark; emits corrections for late trades that change closed bars.
 */
export class BarAggregator {
  private readonly cfg: AggregatorConfig;
  private closed: Map<number, Bar> = new Map();
  private sortedClosed: Bar[] = [];
  private sortedDirty = false;
  private forming: Bar | null = null;
  private seenTrades: Map<string, number> = new Map();
  private lastTradeTs = 0;
  private quoteState: AggregatorQuoteState | null = null;
  private dayOpen: number | null = null;
  private dayHigh: number | null = null;
  private dayLow: number | null = null;
  private dayVolume = 0;
  private sessionDate = "";
  private prevClose: number | null = null;
  private lastTradePrice: number | null = null;
  private lastTradeTsForQuote: number | null = null;
  private bid: number | undefined;
  private ask: number | undefined;
  private bidSize: number | undefined;
  private askSize: number | undefined;
  private lastClose: number | null = null;

  constructor(cfg: AggregatorConfig) {
    this.cfg = cfg;
  }

  get instrumentId(): string {
    return this.cfg.instrumentId;
  }

  private sessionKey(ts: number): string {
    return this.cfg.assetClass === "crypto_spot" ? dateKeyInTz(ts, "UTC") : dateKeyInTz(ts, this.cfg.timezone);
  }

  /** Seed historical closed 1m bars (deduped, sorted). Does not emit events. */
  seed(bars: Bar[], prevClose?: number | null): void {
    let latestClose: number | null = null;
    let latestT = -Infinity;
    for (const b of bars) {
      if (b.interval !== "1m") continue;
      if (b.isClosed) {
        this.closed.set(b.t, { ...b, isClosed: true });
        if (b.t >= latestT) {
          latestT = b.t;
          latestClose = b.c;
        }
      } else if (!this.forming || b.t === this.forming.t) {
        this.forming = { ...b, isClosed: false };
      }
    }
    this.sortedDirty = true;
    if (latestClose != null) this.lastClose = latestClose;
    if (prevClose != null && Number.isFinite(prevClose)) this.prevClose = prevClose;
    if (this.forming) {
      this.sessionDate = this.sessionKey(this.forming.t);
      this.initDayFromBars(bars);
    }
  }

  private initDayFromBars(bars: Bar[]): void {
    const date = this.sessionDate || this.sessionKey(bars[bars.length - 1]?.t ?? 0);
    const dayBars = bars.filter((b) => this.sessionKey(b.t) === date);
    if (!dayBars.length) return;
    this.dayOpen = dayBars[0]!.o;
    this.dayHigh = Math.max(...dayBars.map((b) => b.h));
    this.dayLow = Math.min(...dayBars.map((b) => b.l));
    this.dayVolume = dayBars.reduce((a, b) => a + b.v, 0);
  }

  getSortedClosed(): Bar[] {
    if (this.sortedDirty) {
      this.sortedClosed = [...this.closed.values()].sort((a, b) => a.t - b.t);
      this.sortedDirty = false;
    }
    return this.sortedClosed;
  }

  getForming(): Bar | null {
    return this.forming ? { ...this.forming } : null;
  }

  getLastPrice(): number | null {
    if (this.forming) return this.forming.c;
    if (this.lastTradePrice != null) return this.lastTradePrice;
    return this.lastClose;
  }

  getQuoteState(): AggregatorQuoteState | null {
    return this.quoteState ? { ...this.quoteState } : null;
  }

  setPrevClose(value: number | null | undefined): void {
    if (value != null && Number.isFinite(value) && value > 0) this.prevClose = value;
  }

  setSnapshotQuote(q: Quote | null): void {
    if (!q) return;
    this.lastClose = q.last;
    if (this.prevClose == null) this.prevClose = q.prevClose;
    // Continue day OHLCV from the snapshot so the first live trade does not reset the session stats.
    if (q.open > 0 && q.prevClose > 0) {
      this.sessionDate = this.sessionKey(q.ts);
      this.dayOpen = q.open;
      this.dayHigh = q.high;
      this.dayLow = q.low;
      this.dayVolume = q.volume;
    }
    if (this.bid == null && q.bid != null) this.bid = q.bid;
    if (this.ask == null && q.ask != null) this.ask = q.ask;
    if (!this.quoteState) {
      this.quoteState = {
        instrumentId: this.cfg.instrumentId,
        ts: q.ts,
        last: q.last,
        bid: q.bid,
        ask: q.ask,
        bidSize: q.bidSize,
        askSize: q.askSize,
        open: q.open,
        high: q.high,
        low: q.low,
        prevClose: q.prevClose,
        volume: q.volume,
        change: q.change,
        changePct: q.changePct,
        sessionDate: this.sessionDate || "",
        hasLiveTrade: false,
      };
    }
  }

  private beginSession(ts: number): void {
    const key = this.sessionKey(ts);
    if (this.sessionDate && key !== this.sessionDate) {
      // Roll to a new session: previous last price becomes prevClose.
      const priorLast = this.lastTradePrice ?? this.forming?.c ?? this.lastClose;
      if (priorLast != null) this.prevClose = priorLast;
      this.dayOpen = null;
      this.dayHigh = null;
      this.dayLow = null;
      this.dayVolume = 0;
    }
    this.sessionDate = key;
  }

  private buildQuote(ts: number, price: number, hasLiveTrade: boolean): AggregatorQuoteState {
    const prevClose = this.prevClose ?? this.dayOpen ?? price;
    const open = this.dayOpen ?? price;
    const high = this.dayHigh ?? price;
    const low = this.dayLow ?? price;
    const change = price - prevClose;
    const changePct = prevClose > 0 ? (change / prevClose) * 100 : 0;
    return {
      instrumentId: this.cfg.instrumentId,
      ts,
      last: price,
      bid: this.bid,
      ask: this.ask,
      bidSize: this.bidSize,
      askSize: this.askSize,
      open,
      high,
      low,
      prevClose,
      volume: this.dayVolume,
      change,
      changePct,
      sessionDate: this.sessionDate,
      hasLiveTrade,
    };
  }

  private emitQuote(ts: number, hasLiveTrade = true): void {
    const price = this.getLastPrice();
    if (price == null) return;
    this.quoteState = this.buildQuote(ts, price, hasLiveTrade);
  }

  private tradeKey(tick: TradeTick): string {
    return tick.id ? `id:${tick.id}` : `${tick.ts}|${tick.price}|${tick.size}`;
  }

  private rememberTrade(key: string, ts: number): void {
    this.seenTrades.set(key, ts);
    if (this.seenTrades.size > 4000) {
      // bounded dedupe window
      for (const [k, v] of this.seenTrades) {
        if (ts - v > 120_000) this.seenTrades.delete(k);
      }
      while (this.seenTrades.size > 4000) {
        const first = this.seenTrades.keys().next().value;
        if (first === undefined) break;
        this.seenTrades.delete(first);
      }
    }
  }

  onTrade(tick: TradeTick): AggregatorEvent[] {
    if (!Number.isFinite(tick.price) || tick.price <= 0 || !Number.isFinite(tick.size) || tick.size < 0) return [];
    if (!Number.isFinite(tick.ts) || tick.ts <= 0) return [];
    const key = this.tradeKey(tick);
    if (this.seenTrades.has(key)) return [];
    this.rememberTrade(key, tick.ts);

    // Out-of-order beyond watermark: ignore rather than corrupting the forming bar.
    if (tick.ts + WATERMARK_MS < this.lastTradeTs) return [];
    this.lastTradeTs = Math.max(this.lastTradeTs, tick.ts);
    this.beginSession(tick.ts);
    this.lastTradePrice = tick.price;
    this.lastTradeTsForQuote = tick.ts;

    // day stats
    if (this.dayOpen == null) this.dayOpen = tick.price;
    this.dayHigh = this.dayHigh == null ? tick.price : Math.max(this.dayHigh, tick.price);
    this.dayLow = this.dayLow == null ? tick.price : Math.min(this.dayLow, tick.price);
    this.dayVolume += tick.size;

    const events: AggregatorEvent[] = [];
    const bucket = bucketStart(tick.ts, "1m", this.cfg.assetClass, this.cfg.timezone);

    if (this.forming && bucket === this.forming.t) {
      const f = this.forming;
      f.h = Math.max(f.h, tick.price);
      f.l = Math.min(f.l, tick.price);
      f.c = tick.price;
      f.v += tick.size;
      events.push({ type: "bar_update", bar: { ...f } });
    } else if (this.forming && bucket > this.forming.t) {
      // Roll to new minute: finalize previous forming bar.
      const closedBar: Bar = { ...this.forming, isClosed: true };
      this.closed.set(closedBar.t, closedBar);
      this.sortedDirty = true;
      this.forming = null;
      events.push({ type: "bar_close", bar: closedBar });
      // If more than one minute elapsed, do not invent flat bars.
      this.forming = {
        instrumentId: this.cfg.instrumentId,
        interval: "1m",
        t: bucket,
        o: tick.price,
        h: tick.price,
        l: tick.price,
        c: tick.price,
        v: tick.size,
        session: "regular",
        isClosed: false,
      };
      events.push({ type: "bar_update", bar: { ...this.forming } });
    } else if (this.forming && bucket < this.forming.t) {
      // Late trade for a just-closed bar within the watermark: correct it.
      const existing = this.closed.get(bucket);
      if (existing) {
        const corrected: Bar = {
          ...existing,
          h: Math.max(existing.h, tick.price),
          l: Math.min(existing.l, tick.price),
          c: tick.price,
          v: existing.v + tick.size,
          isClosed: true,
        };
        this.closed.set(bucket, corrected);
        this.sortedDirty = true;
        events.push({ type: "bar_correction", bar: corrected, reason: "late_trade" });
      }
    } else {
      // No forming bar yet: start one.
      this.forming = {
        instrumentId: this.cfg.instrumentId,
        interval: "1m",
        t: bucket,
        o: tick.price,
        h: tick.price,
        l: tick.price,
        c: tick.price,
        v: tick.size,
        session: "regular",
        isClosed: false,
      };
      events.push({ type: "bar_update", bar: { ...this.forming } });
    }
    this.emitQuote(tick.ts, true);
    return events;
  }

  onQuote(tick: QuoteTickInput): boolean {
    let changed = false;
    if (tick.bid != null && Number.isFinite(tick.bid) && tick.bid > 0) {
      this.bid = tick.bid;
      this.bidSize = tick.bidSize;
      changed = true;
    }
    if (tick.ask != null && Number.isFinite(tick.ask) && tick.ask > 0) {
      this.ask = tick.ask;
      this.askSize = tick.askSize;
      changed = true;
    }
    if (tick.last != null && Number.isFinite(tick.last) && tick.last > 0 && this.forming && !this.lastTradePrice) {
      // Quote-only last price does not create bars, but improves quote before first trade.
      this.lastClose = tick.last;
      changed = true;
    }
    if (!changed) return false;
    const ts = tick.ts ?? this.lastTradeTsForQuote ?? Date.now();
    if (this.quoteState) {
      // update existing quote with latest bid/ask/last
      const price = this.getLastPrice() ?? this.quoteState.last;
      this.quoteState = this.buildQuote(ts, price, this.quoteState.hasLiveTrade);
    } else {
      this.emitQuote(ts, false);
    }
    return true;
  }

  /** Advance the clock: finalizes the forming bar once the bar's close time has passed. */
  onClock(now: number): AggregatorEvent[] {
    if (!this.forming) return [];
    if (now >= this.forming.t + 60_000) {
      const closedBar: Bar = { ...this.forming, isClosed: true };
      this.closed.set(closedBar.t, closedBar);
      this.sortedDirty = true;
      this.forming = null;
      this.emitQuote(now, this.quoteState?.hasLiveTrade ?? false);
      return [{ type: "bar_close", bar: closedBar }];
    }
    return [];
  }

  /** All 1m bars (closed + forming) optionally clipped to [from, to] open time. */
  getAllBars1m(from?: number, to?: number): Bar[] {
    const bars = this.getSortedClosed().slice();
    if (this.forming) bars.push({ ...this.forming });
    return bars.filter((b) => (from == null || b.t >= from) && (to == null || b.t <= to));
  }

  /** Current forming bar rolled up to `interval` (cheap: only the current bucket's 1m bars). */
  getFormingBar(interval: Interval): Bar | null {
    if (!this.forming) return null;
    if (interval === "1m") return { ...this.forming };
    const bucket = bucketStart(this.forming.t, interval, this.cfg.assetClass, this.cfg.timezone);
    const pieces = this.getSortedClosed().filter((b) => b.t >= bucket && b.t < this.forming!.t);
    pieces.push({ ...this.forming });
    const rolled = rollupBars(pieces, interval, this.cfg.assetClass, this.cfg.timezone);
    return rolled[0] ?? null;
  }

  /** Bars for a requested interval including the forming bar if same bucket. */
  getBars(interval: Interval, opts?: { limit?: number; from?: number; to?: number; includeForming?: boolean }): Bar[] {
    const all = this.getAllBars1m();
    const rolled = rollupBars(all, interval, this.cfg.assetClass, this.cfg.timezone);
    let out = rolled;
    if (opts?.from != null) out = out.filter((b) => b.t >= opts.from!);
    if (opts?.to != null) out = out.filter((b) => b.t <= opts.to!);
    if (opts?.includeForming === false) out = out.filter((b) => b.isClosed);
    if (opts?.limit != null && out.length > opts.limit) out = out.slice(-opts.limit);
    return out;
  }

  toQuote(now: number, freshness: Quote["freshness"], marketStatus: Quote["marketStatus"]): Quote | null {
    const q = this.quoteState;
    if (!q) return null;
    return {
      instrumentId: q.instrumentId,
      ts: q.ts,
      receivedAt: now,
      last: q.last,
      ...(q.bid != null ? { bid: q.bid } : {}),
      ...(q.ask != null ? { ask: q.ask } : {}),
      ...(q.bidSize != null ? { bidSize: q.bidSize } : {}),
      ...(q.askSize != null ? { askSize: q.askSize } : {}),
      open: q.open,
      high: q.high,
      low: q.low,
      prevClose: q.prevClose,
      volume: q.volume,
      change: q.change,
      changePct: q.changePct,
      freshness,
      marketStatus,
    };
  }
}

export function parseSymbolSession(session: Session): Session {
  return session;
}
