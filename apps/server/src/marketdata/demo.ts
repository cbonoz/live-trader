import { INTERVAL_MS } from "@livetrader/contracts";
import type { AssetClass, Bar, DataFreshness, Instrument, Interval, ProviderEntitlement, ProviderStatus, Quote } from "@livetrader/contracts";
import {
  getCalendarDay,
  isRegularSessionAt,
  sessionBounds,
  tradingDaysEndingAt,
  zonedTimeToUtc,
} from "../calendar/marketCalendar";
import { rollupBars } from "../aggregation/aggregator";
import type { BarRequest, MarketDataProvider, MarketEvent, TradeTick } from "./types";

/* ------------------------------------------------------------------ */
/* Deterministic PRNG helpers                                          */
/* ------------------------------------------------------------------ */

export function hashString(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------ */
/* Catalog                                                            */
/* ------------------------------------------------------------------ */

interface DemoInstrumentDef extends Instrument {
  basePrice: number;
  minuteVol: number;
  spreadTicks: number;
  driftBps: number; // daily drift bias
  volBps: number; // per-minute vol
}

const DEMO_INSTRUMENTS: DemoInstrumentDef[] = [
  {
    id: "us_equity:SPY",
    symbol: "SPY",
    name: "SPDR S&P 500 ETF Trust",
    assetClass: "us_equity",
    exchange: "NYSE Arca",
    currency: "USD",
    timezone: "America/New_York",
    tickSize: 0.01,
    tradable: true,
    basePrice: 684.21,
    minuteVol: 14000,
    spreadTicks: 1,
    driftBps: 2,
    volBps: 4.5,
  },
  {
    id: "us_equity:QQQ",
    symbol: "QQQ",
    name: "Invesco QQQ Trust",
    assetClass: "us_equity",
    exchange: "Nasdaq",
    currency: "USD",
    timezone: "America/New_York",
    tickSize: 0.01,
    tradable: true,
    basePrice: 612.08,
    minuteVol: 9000,
    spreadTicks: 1,
    driftBps: 3,
    volBps: 5.5,
  },
  {
    id: "us_equity:AAPL",
    symbol: "AAPL",
    name: "Apple Inc.",
    assetClass: "us_equity",
    exchange: "Nasdaq",
    currency: "USD",
    timezone: "America/New_York",
    tickSize: 0.01,
    tradable: true,
    basePrice: 248.5,
    minuteVol: 6000,
    spreadTicks: 1,
    driftBps: 1,
    volBps: 6,
  },
  {
    id: "us_equity:NVDA",
    symbol: "NVDA",
    name: "NVIDIA Corporation",
    assetClass: "us_equity",
    exchange: "Nasdaq",
    currency: "USD",
    timezone: "America/New_York",
    tickSize: 0.01,
    tradable: true,
    basePrice: 182.4,
    minuteVol: 12000,
    spreadTicks: 1,
    driftBps: 2,
    volBps: 9,
  },
  {
    id: "us_equity:TSLA",
    symbol: "TSLA",
    name: "Tesla, Inc.",
    assetClass: "us_equity",
    exchange: "Nasdaq",
    currency: "USD",
    timezone: "America/New_York",
    tickSize: 0.01,
    tradable: true,
    basePrice: 421.3,
    minuteVol: 11000,
    spreadTicks: 2,
    driftBps: -1,
    volBps: 11,
  },
  {
    id: "crypto_spot:BTC-USD",
    symbol: "BTC-USD",
    name: "Bitcoin / U.S. Dollar",
    assetClass: "crypto_spot",
    exchange: "Coinbase",
    currency: "USD",
    timezone: "UTC",
    tickSize: 0.01,
    tradable: true,
    basePrice: 49200,
    minuteVol: 12,
    spreadTicks: 50,
    driftBps: 1,
    volBps: 8,
  },
  {
    id: "crypto_spot:ETH-USD",
    symbol: "ETH-USD",
    name: "Ethereum / U.S. Dollar",
    assetClass: "crypto_spot",
    exchange: "Coinbase",
    currency: "USD",
    timezone: "UTC",
    tickSize: 0.01,
    tradable: true,
    basePrice: 3280,
    minuteVol: 120,
    spreadTicks: 100,
    driftBps: 1,
    volBps: 10,
  },
];

const BY_ID = new Map(DEMO_INSTRUMENTS.map((d) => [d.id, d]));

function publicInstrument(d: DemoInstrumentDef): Instrument {
  const { basePrice: _b, minuteVol: _m, spreadTicks: _s, driftBps: _d, volBps: _v, ...inst } = d;
  return inst;
}

function roundTick(p: number, tick: number): number {
  return Math.round(p / tick) * tick;
}

/* ------------------------------------------------------------------ */
/* Deterministic bar generation                                       */
/* ------------------------------------------------------------------ */

/**
 * Generate a full regular session (390 one-minute bars) for a given equity on a trading date.
 * Deterministic from (seed, instrumentId, date). Bars are unadjusted and not stored.
 */
export function generateEquityDayBars(def: DemoInstrumentDef, date: string, seed: number): Bar[] {
  const day = getCalendarDay(date);
  if (!day.isTradingDay) return [];
  const b = sessionBounds(date, "America/New_York");
  const minutes = Math.floor((b.close - b.open) / 60_000);
  const rng = mulberry32(hashString(`${seed}|${def.id}|${date}`));
  const isAnchorDay = date === "2026-12-23";
  const gapMul = isAnchorDay ? 1 : 0.985 + rng() * 0.03;
  let price = roundTick(def.basePrice * gapMul, def.tickSize);
  const bars: Bar[] = [];
  const driftPerMin = def.driftBps / 10_000 / 390;
  const vol = def.volBps / 10_000;
  for (let i = 0; i < minutes; i++) {
    const o = price;
    const shock = (rng() + rng() + rng() - 1.5) * vol * 1.3 + driftPerMin + Math.sin(i / 37 + 0.5) * vol * 0.25;
    const c = roundTick(Math.max(def.tickSize, o * (1 + shock)), def.tickSize);
    const hi = roundTick(Math.max(o, c) * (1 + rng() * vol * 0.7), def.tickSize);
    const lo = roundTick(Math.min(o, c) * (1 - rng() * vol * 0.7), def.tickSize);
    const volume = Math.round(def.minuteVol * (0.55 + rng() * 0.9 + (i < 15 || i > minutes - 16 ? 0.7 : 0)));
    bars.push({
      instrumentId: def.id,
      interval: "1m",
      t: b.open + i * 60_000,
      o,
      h: Math.max(hi, o, c),
      l: Math.min(lo, o, c),
      c,
      v: volume,
      session: "regular",
      isClosed: true,
    });
    price = c;
  }
  return bars;
}

/** Generate a UTC day of 1m bars for a crypto pair. */
export function generateCryptoDayBars(def: DemoInstrumentDef, date: string, seed: number): Bar[] {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const dayStart = Date.UTC(y, m - 1, d);
  const rng = mulberry32(hashString(`${seed}|${def.id}|${date}`));
  const gapMul = 0.985 + rng() * 0.03;
  let price = roundTick(def.basePrice * gapMul, def.tickSize);
  const bars: Bar[] = [];
  const driftPerMin = def.driftBps / 10_000 / 1440;
  const vol = def.volBps / 10_000;
  for (let i = 0; i < 1440; i++) {
    const o = price;
    const shock = (rng() + rng() + rng() - 1.5) * vol * 1.3 + driftPerMin;
    const c = roundTick(Math.max(def.tickSize, o * (1 + shock)), def.tickSize);
    const hi = roundTick(Math.max(o, c) * (1 + rng() * vol * 0.7), def.tickSize);
    const lo = roundTick(Math.min(o, c) * (1 - rng() * vol * 0.7), def.tickSize);
    const volume = Number((def.minuteVol * (0.5 + rng() * 1.2)).toFixed(3));
    bars.push({
      instrumentId: def.id,
      interval: "1m",
      t: dayStart + i * 60_000,
      o,
      h: Math.max(hi, o, c),
      l: Math.min(lo, o, c),
      c,
      v: volume,
      session: "all",
      isClosed: true,
    });
    price = c;
  }
  return bars;
}

/* ------------------------------------------------------------------ */
/* Demo provider                                                       */
/* ------------------------------------------------------------------ */

export interface DemoProviderOptions {
  seed: number;
  scenario: "open" | "closed" | "premarket";
  virtualStart?: string;
  speed: number;
  /** Real-time wall clock injection for tests. */
  realNow?: () => number;
}

function dateKeyUtc(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export class DemoProvider implements MarketDataProvider {
  readonly id = "demo";
  readonly freshness: DataFreshness = "demo";
  readonly entitlement: ProviderEntitlement = {
    providerId: "demo",
    name: "Built-in Demo simulator",
    feedLabel: "Simulated demo data",
    realtime: false,
    consolidated: false,
    delayMinutes: 0,
    exchanges: "Simulated",
    extendedHours: false,
    crypto: true,
    maxWsSymbols: null,
    freshness: "demo",
    attribution: "Simulated demo data — not real market prices.",
    limitations: ["Seeded simulator, not real market prices.", "Demo session uses a virtual clock."],
  };

  private readonly seed: number;
  private readonly speed: number;
  private readonly bootReal: number;
  private readonly bootVirtual: number;
  private readonly bootVirtualMs: number;
  private readonly realNow: () => number;
  private handlers = new Set<(event: MarketEvent) => void>();
  private subscriptions = new Set<string>();
  private timers: Array<ReturnType<typeof setInterval>> = [];
  private simState = new Map<string, { last: number; rng: () => number }>();
  private lastMessageAt: number | null = null;
  private connected = true;
  private closed = false;
  private dayCache = new Map<string, Bar[]>();

  constructor(opts: DemoProviderOptions) {
    this.seed = opts.seed;
    this.speed = opts.speed;
    this.realNow = opts.realNow ?? (() => Date.now());
    this.bootReal = this.realNow();
    if (opts.virtualStart) {
      const parsed = Date.parse(opts.virtualStart);
      if (!Number.isFinite(parsed)) throw new Error(`Invalid DEMO_VIRTUAL_START: ${opts.virtualStart}`);
      this.bootVirtualMs = parsed;
    } else if (opts.scenario === "closed") {
      this.bootVirtualMs = zonedTimeToUtc("2026-12-23", "16:05", "America/New_York");
    } else if (opts.scenario === "premarket") {
      this.bootVirtualMs = zonedTimeToUtc("2026-12-23", "08:30", "America/New_York");
    } else {
      this.bootVirtualMs = zonedTimeToUtc("2026-12-23", "10:30", "America/New_York");
    }
    this.bootVirtual = this.bootVirtualMs;
  }

  async init(): Promise<void> {
    // nothing to warm; deterministic on demand
  }

  now(): number {
    return Math.round(this.bootVirtualMs + (this.realNow() - this.bootReal) * this.speed);
  }

  private dayBars(def: DemoInstrumentDef, date: string): Bar[] {
    const key = `${def.id}|${date}`;
    let bars = this.dayCache.get(key);
    if (!bars) {
      bars = def.assetClass === "crypto_spot" ? generateCryptoDayBars(def, date, this.seed) : generateEquityDayBars(def, date, this.seed);
      if (this.dayCache.size > 400) this.dayCache.clear();
      this.dayCache.set(key, bars);
    }
    return bars;
  }

  /** Full deterministic session bars for replay (not clipped to the virtual clock). */
  getFullDayBarsForDate(instrumentId: string, date: string): Bar[] {
    const def = BY_ID.get(instrumentId);
    if (!def) return [];
    if (def.assetClass !== "crypto_spot" && !getCalendarDay(date).isTradingDay) return [];
    return this.dayBars(def, date).map((b) => ({ ...b }));
  }

  private datesForRange(assetClass: AssetClass, from: number, to: number): string[] {
    if (assetClass === "crypto_spot") {
      const out: string[] = [];
      let d = addDays(dateKeyUtc(from), -1);
      const end = dateKeyUtc(to);
      for (let i = 0; i < 60 && d <= end; i++) {
        out.push(d);
        d = addDays(d, 1);
      }
      return out;
    }
    const fromDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(from));
    return tradingDaysEndingAt(new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(to)), 12).filter((d) => d >= fromDate);
  }

  async listInstruments(): Promise<Instrument[]> {
    return DEMO_INSTRUMENTS.map(publicInstrument);
  }

  async getInstrument(id: string): Promise<Instrument | null> {
    const d = BY_ID.get(id);
    return d ? publicInstrument(d) : null;
  }

  async searchInstruments(query: string, assetClass?: AssetClass, limit = 20): Promise<Instrument[]> {
    const q = query.trim().toLowerCase();
    return DEMO_INSTRUMENTS.filter((d) => (!assetClass || d.assetClass === assetClass) && (!q || d.symbol.toLowerCase().includes(q) || d.name.toLowerCase().includes(q)))
      .slice(0, limit)
      .map(publicInstrument);
  }

  async getBars(req: BarRequest): Promise<Bar[]> {
    const def = BY_ID.get(req.instrumentId);
    if (!def) return [];
    const now = this.now();
    const to = Math.min(req.to ?? now, now + 3_600_000);
    const from = req.from ?? to - 3 * 86_400_000;
    const all: Bar[] = [];
    for (const date of this.datesForRange(def.assetClass, from, to)) {
      const dayBars = this.dayBars(def, date);
      for (const b of dayBars) {
        if (b.t < from || b.t > to) continue;
        if (b.t > now) continue;
        const isClosed = b.t + 60_000 <= now;
        all.push({ ...b, isClosed });
      }
    }
    all.sort((a, b) => a.t - b.t);
    // If the last bar is still forming, only keep closed bars in historical fetch; the live aggregator seeds the forming bar from ticks.
    const closed = all.filter((b) => b.isClosed);
    const rolled = req.interval === "1m" ? closed : rollupBars(closed, req.interval, def.assetClass, def.timezone);
    const limit = req.limit ?? 5000;
    return rolled.slice(-limit);
  }

  private currentBars(def: DemoInstrumentDef, now: number): Bar[] {
    const date = def.assetClass === "crypto_spot" ? dateKeyUtc(now) : new Intl.DateTimeFormat("en-CA", { timeZone: def.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
    return this.dayBars(def, date).filter((b) => b.t <= now);
  }

  private prevCloseFor(def: DemoInstrumentDef, now: number): number {
    if (def.assetClass === "crypto_spot") {
      const prevDate = addDays(dateKeyUtc(now), -1);
      const bars = this.dayBars(def, prevDate);
      return bars[bars.length - 1]?.c ?? def.basePrice;
    }
    const date = new Intl.DateTimeFormat("en-CA", { timeZone: def.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
    const prevDays = tradingDaysEndingAt(date, 3).filter((d) => d < date);
    const prev = prevDays[prevDays.length - 1];
    if (!prev) return def.basePrice;
    const bars = this.dayBars(def, prev);
    return bars[bars.length - 1]?.c ?? def.basePrice;
  }

  private buildQuote(def: DemoInstrumentDef, now: number): Quote | null {
    const bars = this.currentBars(def, now);
    if (!bars.length) {
      // Pre-market / before first bar: last completed session close
      const prevClose = this.prevCloseFor(def, now);
      const date = def.assetClass === "crypto_spot" ? dateKeyUtc(now) : new Intl.DateTimeFormat("en-CA", { timeZone: def.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
      const prevDays = tradingDaysEndingAt(date, 3).filter((d) => d < date);
      const prev = prevDays[prevDays.length - 1];
      const prevBars = prev ? this.dayBars(def, prev) : [];
      if (!prevBars.length) return null;
      const last = prevBars[prevBars.length - 1]!;
      const change = last.c - prevClose;
      return {
        instrumentId: def.id,
        ts: last.t + 60_000,
        receivedAt: now,
        last: last.c,
        open: last.o,
        high: last.h,
        low: last.l,
        prevClose,
        volume: prevBars.reduce((a, b) => a + b.v, 0),
        change,
        changePct: prevClose > 0 ? (change / prevClose) * 100 : 0,
        freshness: "demo",
        marketStatus: "closed",
      };
    }
    const last = bars[bars.length - 1]!;
    const prevClose = this.prevCloseFor(def, now);
    const open = bars[0]!.o;
    let high = -Infinity;
    let low = Infinity;
    let volume = 0;
    for (const b of bars) {
      high = Math.max(high, b.h);
      low = Math.min(low, b.l);
      volume += b.v;
    }
    const spread = Math.max(def.tickSize, def.spreadTicks * def.tickSize);
    const half = spread / 2;
    const change = last.c - prevClose;
    const inRth = def.assetClass === "crypto_spot" || isRegularSessionAt("us_equity", now, def.timezone);
    return {
      instrumentId: def.id,
      ts: Math.min(now, last.t + 59_999),
      receivedAt: now,
      last: last.c,
      bid: roundTick(Math.max(def.tickSize, last.c - half), def.tickSize),
      ask: roundTick(last.c + half, def.tickSize),
      bidSize: 100,
      askSize: 100,
      open,
      high,
      low,
      prevClose,
      volume,
      change,
      changePct: prevClose > 0 ? (change / prevClose) * 100 : 0,
      freshness: "demo",
      marketStatus: inRth ? "open" : "closed",
    };
  }

  async getSnapshot(instrumentId: string): Promise<Quote | null> {
    const def = BY_ID.get(instrumentId);
    if (!def) return null;
    return this.buildQuote(def, this.now());
  }

  private ensureSim(def: DemoInstrumentDef, now: number): { last: number; rng: () => number } {
    let st = this.simState.get(def.id);
    if (!st) {
      const quote = this.buildQuote(def, now);
      st = { last: quote?.last ?? def.basePrice, rng: mulberry32(hashString(`${this.seed}|ticks|${def.id}`) ^ Math.floor(now / 60_000)) };
      this.simState.set(def.id, st);
    }
    return st;
  }

  private emit(event: MarketEvent): void {
    for (const h of this.handlers) {
      try {
        h(event);
      } catch {
        // listener errors must not break the simulator
      }
    }
  }

  private tickInstrument(def: DemoInstrumentDef): void {
    const now = this.now();
    if (def.assetClass !== "crypto_spot" && !isRegularSessionAt("us_equity", now, def.timezone)) return;
    const st = this.ensureSim(def, now);
    const volStep = (def.volBps / 10_000) * 0.22;
    // Mean-revert slightly toward the last generated minute close to stay coherent with seeded history.
    const r = st.rng();
    const price = roundTick(Math.max(def.tickSize, st.last * (1 + (r - 0.5) * 2 * volStep)), def.tickSize);
    st.last = price;
    // ~4 ticks/sec → 240 ticks/min; aim for roughly one `minuteVol` per minute on average.
    const rawSize = (def.minuteVol / 200) * (0.4 + st.rng() * 1.2);
    const size = def.assetClass === "crypto_spot" ? Number(rawSize.toFixed(4)) : Math.max(1, Math.round(rawSize));
    const trade: TradeTick = { instrumentId: def.id, ts: now, price, size, id: `${def.id}:${now}:${Math.floor(st.rng() * 1e9)}` };
    this.lastMessageAt = now;
    this.emit({ type: "trade", tick: trade });
    const spread = Math.max(def.tickSize, def.spreadTicks * def.tickSize);
    this.emit({
      type: "quote",
      tick: { instrumentId: def.id, ts: now, bid: roundTick(Math.max(def.tickSize, price - spread / 2), def.tickSize), ask: roundTick(price + spread / 2, def.tickSize), bidSize: 100, askSize: 100 },
    });
  }

  async setSubscriptions(instrumentIds: string[]): Promise<void> {
    this.subscriptions = new Set(instrumentIds.filter((id) => BY_ID.has(id)));
    this.stopTimers();
    if (this.closed) return;
    // Prime simulation state with the latest quote so ticks continue from the current generated price.
    const now = this.now();
    for (const id of this.subscriptions) {
      const def = BY_ID.get(id)!;
      this.simState.delete(id);
      this.ensureSim(def, now);
    }
    const timer = setInterval(() => {
      for (const id of this.subscriptions) {
        const def = BY_ID.get(id);
        if (def) this.tickInstrument(def);
      }
    }, 250);
    // Do not keep the process alive solely for demo ticks in tests.
    if (typeof timer === "object" && "unref" in timer) timer.unref();
    this.timers.push(timer);
  }

  private stopTimers(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  onEvent(handler: (event: MarketEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  getStatus(): ProviderStatus {
    return {
      providerId: this.id,
      connected: this.connected,
      feedLabel: this.entitlement.feedLabel,
      freshness: "demo",
      lastMessageAt: this.lastMessageAt,
      lastError: null,
      reconnects: 0,
      subscribedSymbols: [...this.subscriptions],
      entitlement: this.entitlement,
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    this.stopTimers();
    this.handlers.clear();
  }
}

export const DEMO_INTERVAL_MS = INTERVAL_MS;
