import { EventEmitter } from "node:events";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { FORECAST_HORIZONS, INTERVAL_MS } from "@livetrader/contracts";
import type {
  AppStatus,
  Bar,
  DataFreshness,
  Forecast,
  ForecastBundle,
  ForecastHorizon,
  IndicatorSnapshotMessage,
  Instrument,
  Interval,
  ModelCard,
  ProviderStatus,
  Quote,
  Scorecard,
  SessionInfo,
  TechnicalsSummary,
  WatchlistQuote,
} from "@livetrader/contracts";
import { SNAPSHOT_CONFIGS, buildTechnicalsSummary, computeSnapshot, getIndicator, PRESETS } from "@livetrader/indicators";
import type { IndicatorLatest, IndicatorSnapshotMessage as SnapMsg } from "@livetrader/contracts";
import { buildReadCopyText, generateRead, type ReadTechnicals } from "@livetrader/forecast-narrative";
import type { AppConfig } from "../config";
import type { DbHandle } from "../db/client";
import * as schema from "../db/schema";
import {
  dateKeyInTz,
  equitySessionAt,
  horizonCrossesClose,
  isRegularSessionAt,
  sessionClock,
  sessionInfoFor,
  getCalendarDay,
  sessionBounds,
  zonedTimeToUtc,
} from "../calendar/marketCalendar";
import { BarAggregator, rollupBars } from "../aggregation/aggregator";
import { BASELINE_DESCRIPTION, BASELINE_MODEL_KEY, computeBaselineForecast } from "../forecasts/baseline";
import { predictWithMl } from "../forecasts/mlClient";
import type { MarketDataProvider, MarketEvent } from "../marketdata/types";

export const FORECAST_INTERVALS: Array<"1m" | "5m"> = ["1m", "5m"];
const ALL_INTERVALS: Interval[] = ["1m", "5m", "15m", "1h", "1d"];
const STALE_EQUITY_MS = 15_000;
const STALE_CRYPTO_MS = 30_000;

export function baselineVersion(assetClass: string, interval: string): string {
  return `${BASELINE_MODEL_VERSION}:${assetClass}:${interval}`;
}
export const BASELINE_MODEL_VERSION = "baseline_drift_vol.v1";

interface InstrumentState {
  instrument: Instrument;
  aggregator: BarAggregator;
  ready: Promise<void> | null;
  lastEventAt: number;
  stale: boolean;
  staleSince: number | null;
  session: SessionInfo | null;
  lastPhaseKey: string;
  snapshots: Map<Interval, IndicatorSnapshotMessage & { latest?: IndicatorLatest[] }>;
  technicalsCache: Map<string, TechnicalsSummary>;
  forecastCache: Map<string, Forecast>;
  pendingOutcomes: Map<string, Forecast>;
  lastWatchlistLast: number | null;
  relVolCache: { at: number; value: number | null };
  prevSnapshot: Record<string, Record<string, number | null>> | null;
}

export interface QuoteSnapshot {
  quote: Quote;
  session: SessionInfo;
  stale: boolean;
}

export class MarketEngine {
  readonly ee = new EventEmitter();
  private states = new Map<string, InstrumentState>();
  private desired = new Set<string>();
  private clockTimer: ReturnType<typeof setInterval> | null = null;
  private statusTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private providerUnsub: (() => void) | null = null;
  private lastProviderStatusKey = "";
  private persistQueue: Array<{ instrumentId: string; bar: Bar }> = [];
  private persistTimer: ReturnType<typeof setInterval> | null = null;
  private lastWallNow = Date.now();

  constructor(
    readonly cfg: AppConfig,
    readonly dbh: DbHandle,
    readonly provider: MarketDataProvider,
  ) {
    this.ee.setMaxListeners(100);
  }

  get db() {
    return this.dbh.db;
  }

  now(): number {
    return this.provider.now();
  }

  async init(): Promise<void> {
    await this.provider.init();
    this.providerUnsub = this.provider.onEvent((ev) => this.onProviderEvent(ev));
    await this.seedModelRegistry();
    this.clockTimer = setInterval(() => this.onClockTick(), 500);
    if (this.clockTimer && typeof this.clockTimer === "object" && "unref" in this.clockTimer) this.clockTimer.unref();
    this.persistTimer = setInterval(() => {
      void this.flushPersist();
    }, 1000);
    if (this.persistTimer && typeof this.persistTimer === "object" && "unref" in this.persistTimer) this.persistTimer.unref();
    await this.setDesiredInstruments(this.cfg.defaultWatchlist, this.cfg.defaultInstrument);
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.clockTimer) clearInterval(this.clockTimer);
    if (this.persistTimer) clearInterval(this.persistTimer);
    if (this.statusTimer) clearInterval(this.statusTimer);
    this.providerUnsub?.();
    await this.flushPersist();
    await this.provider.close();
    this.ee.removeAllListeners();
  }

  on(event: string, listener: (...args: any[]) => void): () => void {
    this.ee.on(event, listener);
    return () => this.ee.off(event, listener);
  }

  /* ------------------------------------------------------------------ */
  /* Instruments & subscriptions                                         */
  /* ------------------------------------------------------------------ */

  async searchInstruments(query: string, assetClass?: "us_equity" | "crypto_spot", limit = 20): Promise<Instrument[]> {
    return this.provider.searchInstruments(query, assetClass, limit);
  }

  async getInstrument(instrumentId: string): Promise<Instrument | null> {
    const st = this.states.get(instrumentId);
    if (st) return st.instrument;
    return this.provider.getInstrument(instrumentId);
  }

  async setDesiredInstruments(ids: string[], extra?: string): Promise<void> {
    const next = new Set(ids.filter((id) => /^(us_equity|crypto_spot):/.test(id)));
    if (extra) next.add(extra);
    // Keep default instruments warm always so the app is responsive right after boot.
    for (const id of this.cfg.defaultWatchlist) next.add(id);
    this.desired = next;
    const list = [...next];
    await Promise.all(list.map((id) => this.ensureInstrument(id).catch(() => null)));
    await this.provider.setSubscriptions(list.filter((id) => this.states.has(id)));
  }

  private async ensureInstrument(instrumentId: string): Promise<InstrumentState> {
    const existing = this.states.get(instrumentId);
    if (existing) {
      if (existing.ready) await existing.ready;
      return existing;
    }
    const instrument = await this.provider.getInstrument(instrumentId);
    if (!instrument) throw new Error(`Unknown instrument: ${instrumentId}`);
    const now = this.now();
    const state: InstrumentState = {
      instrument,
      aggregator: new BarAggregator({ instrumentId, assetClass: instrument.assetClass, timezone: instrument.timezone }),
      ready: null,
      lastEventAt: now,
      stale: false,
      staleSince: null,
      session: null,
      lastPhaseKey: "",
      snapshots: new Map(),
      technicalsCache: new Map(),
      forecastCache: new Map(),
      pendingOutcomes: new Map(),
      lastWatchlistLast: null,
      relVolCache: { at: 0, value: null },
      prevSnapshot: null,
    };
    this.states.set(instrumentId, state);
    state.ready = (async () => {
      try {
        const from = now - 16 * 86_400_000;
        const [bars, snapshot] = await Promise.all([
          this.provider.getBars({ instrumentId, interval: "1m", from, to: now, limit: 6000 }),
          this.provider.getSnapshot(instrumentId).catch(() => null),
        ]);
        const closed = bars.filter((b) => b.isClosed);
        state.aggregator.seed(closed, snapshot?.prevClose ?? null);
        if (snapshot) {
          state.aggregator.setSnapshotQuote(snapshot);
          state.lastWatchlistLast = snapshot.last;
        }
        state.lastEventAt = this.now();
        state.session = this.computeSessionInfo(state, this.now());
        state.lastPhaseKey = `${state.session.phase}|${state.session.sessionLabel}|${state.session.stale ?? false}`;
        await this.loadPendingOutcomes(state);
        void this.persistSeedBars(closed);
      } finally {
        state.ready = null;
      }
    })();
    await state.ready;
    return state;
  }

  private async stateFor(instrumentId: string): Promise<InstrumentState> {
    const st = this.states.get(instrumentId);
    if (st) {
      if (st.ready) await st.ready;
      return st;
    }
    if (this.desired.has(instrumentId)) return this.ensureInstrument(instrumentId);
    return this.ensureInstrument(instrumentId);
  }

  /* ------------------------------------------------------------------ */
  /* Provider events                                                     */
  /* ------------------------------------------------------------------ */

  private onProviderEvent(event: MarketEvent): void {
    if (this.closed) return;
    if (event.type === "status") {
      const status = event.status;
      const key = `${status.connected}|${status.lastError ?? ""}|${status.subscribedSymbols.join(",")}`;
      if (key !== this.lastProviderStatusKey) {
        this.lastProviderStatusKey = key;
        this.ee.emit("provider_status", status);
      }
      this.ee.emit("status", status);
      return;
    }
    const instrumentId = event.type === "trade" ? event.tick.instrumentId : event.tick.instrumentId;
    const state = this.states.get(instrumentId);
    if (!state) return;
    if (event.type === "trade") {
      const tick = event.tick;
      if (state.instrument.assetClass !== "crypto_spot" && !isRegularSessionAt("us_equity", tick.ts, state.instrument.timezone)) {
        return; // v1 ignores extended-hours prints for equities
      }
      state.lastEventAt = Math.max(state.lastEventAt, this.now());
      const events = state.aggregator.onTrade(tick);
      for (const ev of events) {
        if (ev.type === "bar_update") {
          this.ee.emit("bar_update", { instrumentId, bar1m: ev.bar });
          const q = this.buildQuote(state, this.now());
          if (q) this.ee.emit("quote", { instrumentId, quote: q });
        } else if (ev.type === "bar_close") {
          this.handleClosedBar(state, ev.bar);
        } else if (ev.type === "bar_correction") {
          this.ee.emit("bar_correction", { instrumentId, interval: "1m", bar: ev.bar, reason: ev.reason });
          this.refreshIndicatorsAfterCorrection(state);
        }
      }
    } else if (event.type === "quote") {
      const tick = event.tick;
      if (state.instrument.assetClass !== "crypto_spot" && !isRegularSessionAt("us_equity", tick.ts, state.instrument.timezone)) return;
      const changed = state.aggregator.onQuote(tick);
      if (changed) {
        state.lastEventAt = Math.max(state.lastEventAt, this.now());
        const q = this.buildQuote(state, this.now());
        if (q) this.ee.emit("quote", { instrumentId, quote: q });
      }
    }
  }

  private handleClosedBar(state: InstrumentState, bar1m: Bar): void {
    const { instrument } = state;
    const tz = instrument.assetClass === "crypto_spot" ? "UTC" : instrument.timezone;
    this.ee.emit("bar_close", { instrumentId: instrument.id, interval: "1m", bar: bar1m });
    this.onIntervalBarClosed(state, "1m", bar1m);
    this.enqueuePersist(bar1m);
    // Higher interval closes
    const nextMinute = bar1m.t + 60_000;
    for (const interval of ["5m", "15m", "1h", "1d"] as Interval[]) {
      let closes = false;
      if (interval === "1d") {
        if (instrument.assetClass === "crypto_spot") {
          closes = nextMinute % 86_400_000 === 0;
        } else {
          const date = dateKeyInTz(bar1m.t, tz);
          const day = getCalendarDay(date);
          const bounds = sessionBounds(date, tz);
          closes = day.isTradingDay && nextMinute >= bounds.close;
        }
      } else if (instrument.assetClass === "crypto_spot") {
        const step = INTERVAL_MS[interval];
        closes = Math.floor(nextMinute / step) !== Math.floor(bar1m.t / step);
      } else {
        const date = dateKeyInTz(bar1m.t, tz);
        const bounds = sessionBounds(date, tz);
        const step = INTERVAL_MS[interval];
        const sameBucket = Math.floor((nextMinute - bounds.open) / step) === Math.floor((bar1m.t - bounds.open) / step);
        const sessionEnded = nextMinute >= bounds.close;
        closes = !sameBucket || sessionEnded;
      }
      if (!closes) continue;
      const rolled = state.aggregator.getBars(interval, { includeForming: false, limit: 2 });
      const closedRolled = rolled.filter((b) => b.isClosed).pop();
      if (closedRolled) {
        this.ee.emit("bar_close", { instrumentId: instrument.id, interval, bar: closedRolled });
        this.onIntervalBarClosed(state, interval, closedRolled);
        this.enqueuePersist(closedRolled);
      }
    }
  }

  private onIntervalBarClosed(state: InstrumentState, interval: Interval, bar: Bar): void {
    // Recompute finalized indicator snapshot and publish.
    const snapshot = this.computeSnapshotNow(state, interval, false);
    state.snapshots.set(interval, snapshot);
    this.ee.emit("indicators", { instrumentId: state.instrument.id, interval, snapshot });
    if ((interval === "1m" || interval === "5m") && FORECAST_INTERVALS.includes(interval)) {
      const asOf = bar.t + INTERVAL_MS[interval];
      // Only schedule for bars that closed during an active session for the instrument.
      const tz = state.instrument.timezone;
      const phaseBeforeClose =
        state.instrument.assetClass === "crypto_spot" ? "24/7" : equitySessionAt(asOf - 1, false, tz).phase;
      if (phaseBeforeClose === "open" || phaseBeforeClose === "24/7") {
        void this.generateForecastsForAnchor(state, interval, asOf);
      }
    }
    // Grade any outcomes that completed with this bar.
    if (FORECAST_INTERVALS.includes(interval as "1m" | "5m")) void this.gradePending(state, interval as "1m" | "5m");
  }

  private refreshIndicatorsAfterCorrection(state: InstrumentState): void {
    for (const interval of ALL_INTERVALS) {
      const snapshot = this.computeSnapshotNow(state, interval, false);
      state.snapshots.set(interval, snapshot);
      this.ee.emit("indicators", { instrumentId: state.instrument.id, interval, snapshot });
    }
  }

  /* ------------------------------------------------------------------ */
  /* Clock loop: finalize bars, staleness, session changes               */
  /* ------------------------------------------------------------------ */

  private onClockTick(): void {
    if (this.closed) return;
    const now = this.now();
    this.lastWallNow = Date.now();
    for (const state of this.states.values()) {
      if (state.ready) continue;
      const events = state.aggregator.onClock(now);
      for (const ev of events) {
        if (ev.type === "bar_close") this.handleClosedBar(state, ev.bar);
      }
      const session = this.computeSessionInfo(state, now);
      const phaseKey = `${session.phase}|${session.sessionLabel}|${session.stale ?? false}|${session.marketStatus}`;
      if (phaseKey !== state.lastPhaseKey) {
        state.lastPhaseKey = phaseKey;
        state.session = session;
        this.ee.emit("session", { instrumentId: state.instrument.id, session });
      } else {
        state.session = session;
      }
    }
  }

  private computeSessionInfo(state: InstrumentState, now: number): SessionInfo {
    const { instrument } = state;
    const openForStale = instrument.assetClass === "crypto_spot" ? true : equitySessionAt(now, false, instrument.timezone).isRegularOpen;
    const threshold = instrument.assetClass === "crypto_spot" ? STALE_CRYPTO_MS : STALE_EQUITY_MS;
    const stale = openForStale && now - state.lastEventAt > threshold;
    state.stale = stale;
    state.staleSince = stale ? state.lastEventAt : null;
    // SessionInfo.lastUpdate is a timestamp (provider event / last trade time), never a price.
    const lastUpdate = state.aggregator.getQuoteState()?.ts ?? null;
    return sessionInfoFor(
      instrument.id,
      instrument.assetClass,
      now,
      {
        assetClass: instrument.assetClass,
        freshness: this.provider.freshness,
        extendedEntitled: this.provider.entitlement.extendedHours,
        lastUpdate,
        stale,
        staleSince: state.staleSince,
        ...(stale ? { note: "No fresh provider data within the staleness threshold." } : {}),
      },
      instrument.timezone,
    );
  }

  getSessionInfo(instrumentId: string): SessionInfo | null {
    const st = this.states.get(instrumentId);
    if (!st) return null;
    return this.computeSessionInfo(st, this.now());
  }

  getProviderStatus(): ProviderStatus {
    return this.provider.getStatus();
  }

  async getAppStatus(): Promise<AppStatus> {
    const mlConfigured = this.cfg.forecastModelMode === "ml_if_champion";
    let reachable: boolean | null = null;
    if (mlConfigured) {
      try {
        const res = await fetch(`${this.cfg.mlServiceUrl}/health`, { signal: AbortSignal.timeout(Math.min(300, this.cfg.mlTimeoutMs)) });
        reachable = res.ok;
      } catch {
        reachable = false;
      }
    }
    return {
      mode: this.provider.id === "demo" ? "demo" : "live",
      provider: this.getProviderStatus(),
      serverTime: Date.now(),
      forecastEnabled: this.cfg.forecastEnabled,
      forecastIntrabarEnabled: this.cfg.forecastIntrabarEnabled,
      defaultInstrument: this.cfg.defaultInstrument,
      defaultWatchlist: this.cfg.defaultWatchlist,
      appTimezone: this.cfg.appTimezone,
      mlService: { configured: mlConfigured, reachable, mode: this.cfg.forecastModelMode },
      version: "1.0.0",
    };
  }

  /* ------------------------------------------------------------------ */
  /* Quotes / bars / snapshots                                           */
  /* ------------------------------------------------------------------ */

  private lastPrice(state: InstrumentState): number | null {
    return state.aggregator.getLastPrice() ?? state.aggregator.getQuoteState()?.last ?? null;
  }

  private buildQuote(state: InstrumentState, now: number): Quote | null {
    const session = this.computeSessionInfo(state, now);
    const q = state.aggregator.toQuote(now, this.provider.freshness, session.marketStatus);
    return q;
  }

  getQuote(instrumentId: string): Quote | null {
    const state = this.states.get(instrumentId);
    if (!state) return null;
    return this.buildQuote(state, this.now());
  }

  async waitInstrument(instrumentId: string): Promise<void> {
    await this.stateFor(instrumentId);
  }

  getBars(instrumentId: string, interval: Interval, opts?: { limit?: number; from?: number; to?: number }): Bar[] {
    const state = this.states.get(instrumentId);
    if (!state) return [];
    const bars = state.aggregator.getBars(interval, { limit: opts?.limit ?? 1000, from: opts?.from, to: opts?.to });
    if (interval === "1d") return bars;
    return bars;
  }

  getFormingBar(instrumentId: string, interval: Interval): Bar | null {
    const state = this.states.get(instrumentId);
    if (!state) return null;
    return state.aggregator.getFormingBar(interval);
  }

  private indicatorContext(instrument: Instrument) {
    return { timezone: instrument.assetClass === "crypto_spot" ? "UTC" : instrument.timezone };
  }

  computeSnapshotNow(state: InstrumentState, interval: Interval, includeForming: boolean) {
    const bars = state.aggregator.getBars(interval, { includeForming, limit: 1500 });
    return computeSnapshot(state.instrument.id, interval, bars, {
      includeFormingBar: includeForming && Boolean(state.aggregator.getFormingBar(interval)),
      finalized: !includeForming,
      ctx: this.indicatorContext(state.instrument),
    });
  }

  getIndicatorSnapshot(instrumentId: string, interval: Interval, includeForming = true): (IndicatorSnapshotMessage & { latest?: IndicatorLatest[] }) | null {
    const state = this.states.get(instrumentId);
    if (!state) return null;
    const hasForming = includeForming && Boolean(state.aggregator.getFormingBar(interval));
    const snap = this.computeSnapshotNow(state, interval, hasForming);
    return snap;
  }

  getTechnicals(instrumentId: string, interval: Interval, includeForming = false): TechnicalsSummary | null {
    const state = this.states.get(instrumentId);
    if (!state) return null;
    const bars = state.aggregator.getBars(interval, { includeForming: false, limit: 1500 });
    if (!bars.length) return null;
    const snap = this.computeSnapshotNow(state, interval, includeForming);
    const key = `${interval}|${snap.asOf ?? 0}|${includeForming}`;
    const cached = state.technicalsCache.get(key);
    if (cached) return cached;
    const closedOnly = bars.filter((b) => b.isClosed);
    const prevBars = closedOnly.slice(0, -1);
    let previous: Record<string, Record<string, number | null>> | undefined;
    if (prevBars.length > 1) {
      const prevSnap = computeSnapshot(instrumentId, interval, prevBars, { includeFormingBar: false, finalized: true, ctx: this.indicatorContext(state.instrument) });
      previous = prevSnap.values;
    }
    const close = includeForming && bars[bars.length - 1] && !bars[bars.length - 1]!.isClosed ? bars[bars.length - 1]!.c : closedOnly[closedOnly.length - 1]!.c;
    const summary = buildTechnicalsSummary({ snapshot: snap, close, previous });
    if (state.technicalsCache.size > 30) state.technicalsCache.clear();
    state.technicalsCache.set(key, summary);
    return summary;
  }

  getReadTechnicals(instrumentId: string, interval: Interval): ReadTechnicals | undefined {
    const state = this.states.get(instrumentId);
    if (!state) return undefined;
    const snap = this.computeSnapshotNow(state, interval, false);
    const bars = state.aggregator.getBars(interval, { includeForming: false, limit: 1500 });
    const last = bars[bars.length - 1];
    if (!last) return undefined;
    const v = snap.values;
    return {
      close: last.c,
      vwap: v["vwap"]?.vwap ?? null,
      ema9: v["ema:9"]?.ema ?? null,
      ema21: v["ema:21"]?.ema ?? null,
      sma20: v["sma:20"]?.sma ?? null,
      sma50: v["sma:50"]?.sma ?? null,
      rsi: v["rsi:14"]?.rsi ?? null,
      macdHistogram: v["macd:12:26:9"]?.histogram ?? null,
      atrPct: v["atr:14"]?.atrPct ?? null,
      bandwidth: v["bollinger:20:2"]?.bandwidth ?? null,
    };
  }

  getLastPriceFor(instrumentId: string): number | null {
    const st = this.states.get(instrumentId);
    return st ? this.lastPrice(st) : null;
  }

  getTradingContext(instrumentId: string): { instrument: Instrument; quote: Quote | null; session: SessionInfo; stale: boolean; now: number } | null {
    const st = this.states.get(instrumentId);
    if (!st) return null;
    const now = this.now();
    const session = this.computeSessionInfo(st, now);
    const quote = this.buildQuote(st, now);
    return { instrument: st.instrument, quote, session, stale: session.stale ?? false, now };
  }

  getSpreadBps(instrumentId: string): number | null {
    const q = this.getQuote(instrumentId);
    if (!q || q.bid == null || q.ask == null || q.bid <= 0) return null;
    return ((q.ask - q.bid) / ((q.ask + q.bid) / 2)) * 10_000;
  }

  getMarketClock(instrument: Instrument): { minutesSinceOpen: number | null; minutesUntilClose: number | null } {
    return sessionClock(instrument.assetClass, this.now(), instrument.timezone);
  }

  /* ------------------------------------------------------------------ */
  /* Watchlist quotes                                                    */
  /* ------------------------------------------------------------------ */

  getWatchlistQuote(instrumentId: string): WatchlistQuote | null {
    const state = this.states.get(instrumentId);
    if (!state) return null;
    const now = this.now();
    const quote = this.buildQuote(state, now);
    const session = this.computeSessionInfo(state, now);
    if (!quote) return null;
    const direction: WatchlistQuote["direction"] =
      state.lastWatchlistLast == null ? "flat" : quote.last > state.lastWatchlistLast ? "up" : quote.last < state.lastWatchlistLast ? "down" : "flat";
    state.lastWatchlistLast = quote.last;
    const gapPct = quote.prevClose > 0 ? ((quote.open - quote.prevClose) / quote.prevClose) * 100 : null;
    const relVol = this.computeRelativeVolume(state, now);
    return {
      instrumentId,
      ts: quote.ts,
      last: quote.last,
      change: quote.change,
      changePct: quote.changePct,
      prevClose: quote.prevClose,
      open: quote.open,
      gapPct,
      relativeVolume: relVol,
      sessionLabel: session.sessionLabel,
      marketStatus: session.marketStatus,
      freshness: quote.freshness,
      direction,
    };
  }

  private computeRelativeVolume(state: InstrumentState, now: number): number | null {
    if (state.instrument.assetClass !== "us_equity") return null;
    if (state.relVolCache.at && now - state.relVolCache.at < 5_000) return state.relVolCache.value;
    const tz = state.instrument.timezone;
    const today = dateKeyInTz(now, tz);
    const bounds = sessionBounds(today, tz);
    const closeAt = Math.min(now, bounds.close);
    if (!bounds.isTradingDay || now < bounds.open) {
      state.relVolCache = { at: now, value: null };
      return null;
    }
    const elapsedMs = closeAt - bounds.open;
    const bars = state.aggregator.getSortedClosed();
    const sums = new Map<string, number>();
    for (const b of bars) {
      const d = dateKeyInTz(b.t, tz);
      if (d === today) continue;
      if (getCalendarDay(d).isTradingDay) {
        const db = sessionBounds(d, tz);
        if (b.t >= db.open && b.t < db.open + elapsedMs) sums.set(d, (sums.get(d) ?? 0) + b.v);
      }
    }
    const prior = [...sums.values()];
    const q = state.aggregator.getQuoteState();
    if (!prior.length || !q || q.volume <= 0) {
      state.relVolCache = { at: now, value: null };
      return null;
    }
    const avg = prior.reduce((a, b) => a + b, 0) / prior.length;
    const value = avg > 0 ? q.volume / avg : null;
    state.relVolCache = { at: now, value };
    return value;
  }

  /* ------------------------------------------------------------------ */
  /* Forecasts                                                           */
  /* ------------------------------------------------------------------ */

  private forecastCacheKey(instrumentId: string, interval: string, asOf: number, horizonMinutes: number): string {
    return `${instrumentId}|${interval}|${asOf}|${horizonMinutes}`;
  }

  /**
   * Compute one forecast for a horizon. In baseline mode (default) this is purely in-server baseline_drift_vol.
   * In ml_if_champion mode the optional Python sidecar is asked first; any timeout/error/invalid payload logs a fallback
   * and returns the in-server baseline, so ticks and charts are never blocked or blanked.
   */
  private async computeForecastForHorizon(
    state: InstrumentState,
    interval: "1m" | "5m",
    horizon: ForecastHorizon,
    asOf: number,
    bars: Bar[],
    phase: "pre" | "open" | "post" | "closed" | "24/7",
    dataStale: boolean,
  ): Promise<Forecast> {
    const { instrument } = state;
    const modelVersion = baselineVersion(instrument.assetClass, interval);
    const baseline = computeBaselineForecast({
      instrumentId: instrument.id,
      horizonMinutes: horizon,
      asOf,
      bars,
      ctx: {
        assetClass: instrument.assetClass,
        interval,
        timezone: instrument.assetClass === "crypto_spot" ? "UTC" : instrument.timezone,
        phase,
        dataStale,
        enabled: this.cfg.forecastEnabled,
        modelVersion,
      },
    });
    if (this.cfg.forecastModelMode !== "ml_if_champion" || dataStale || !this.cfg.forecastEnabled) return baseline;
    if (instrument.assetClass !== "crypto_spot" && phase !== "open") return baseline;
    const ml = await predictWithMl({ instrumentId: instrument.id, assetClass: instrument.assetClass, interval, horizonMinutes: horizon, asOf, bars }, this.cfg);
    if (ml && baseline.anchorPrice != null) {
      ml.anchorPrice = baseline.anchorPrice;
      ml.createdAt = Date.now();
      return ml;
    }
    console.warn(
      JSON.stringify({
        level: "warn",
        msg: "forecast_ml_fallback",
        instrumentId: instrument.id,
        interval,
        horizonMinutes: horizon,
        asOf,
        reason: "ML sidecar unavailable, timed out, or returned an invalid payload",
        servedModel: "baseline_drift_vol",
      }),
    );
    return { ...baseline, fallback: true };
  }

  private async generateForecastsForAnchor(state: InstrumentState, interval: "1m" | "5m", asOf: number): Promise<Forecast[]> {
    const { instrument } = state;
    const modelVersion = baselineVersion(instrument.assetClass, interval);
    const bars = state.aggregator.getBars(interval, { includeForming: false, limit: 1200 });
    const sessionAtClose = instrument.assetClass === "crypto_spot" ? null : equitySessionAt(asOf - 1, false, instrument.timezone);
    const phase = instrument.assetClass === "crypto_spot" ? "24/7" : (sessionAtClose?.phase ?? "closed");
    const staleAtClose = state.stale && asOf >= this.now() - INTERVAL_MS[interval] - 1000;
    const out: Forecast[] = [];
    const createdAt = Date.now();
    for (const horizon of FORECAST_HORIZONS[interval]) {
      const key = this.forecastCacheKey(instrument.id, interval, asOf, horizon);
      let f = state.forecastCache.get(key);
      if (!f) {
        f = await this.computeForecastForHorizon(state, interval, horizon, asOf, bars, phase, staleAtClose);
        f.createdAt = createdAt;
        state.forecastCache.set(key, f);
        if (state.forecastCache.size > 600) {
          const oldest = state.forecastCache.keys().next().value;
          if (oldest) state.forecastCache.delete(oldest);
        }
        // Persist only real session-time forecasts (not synthetic market-closed abstains).
        if (f.status === "ok" || f.reason === "horizon_crosses_close" || f.reason === "liquidity") {
          await this.persistForecast(f).catch(() => {});
        }
        if (f.status === "ok") state.pendingOutcomes.set(f.id, f);
      }
      out.push(f);
      this.ee.emit("forecast", { instrumentId: instrument.id, forecast: f });
    }
    return out;
  }

  private async loadPendingOutcomes(state: InstrumentState): Promise<void> {
    try {
      const rows = await this.db
        .select({ f: schema.forecasts })
        .from(schema.forecasts)
        .leftJoin(schema.forecastOutcomes, eq(schema.forecasts.id, schema.forecastOutcomes.forecastId))
        .where(and(eq(schema.forecasts.instrumentId, state.instrument.id), eq(schema.forecasts.status, "ok"), isNull(schema.forecastOutcomes.forecastId)))
        .limit(200);
      for (const r of rows) {
        const f = rowToForecast(r.f);
        if (f.status === "ok") state.pendingOutcomes.set(f.id, f);
      }
    } catch {
      // DB may be unavailable; grading still works in-memory for newly created forecasts
    }
  }

  private async gradePending(state: InstrumentState, interval: "1m" | "5m"): Promise<void> {
    const now = this.now();
    const intervalMs = INTERVAL_MS[interval];
    for (const [id, f] of state.pendingOutcomes) {
      if (f.interval !== interval) continue;
      const targetClose = f.asOf + f.horizonMinutes * 60_000;
      if (targetClose > now) continue;
      if (f.anchorPrice == null || f.quantiles == null || f.directionProbUp == null) continue;
      const bars = state.aggregator.getBars(interval, { includeForming: false, limit: 2400 });
      const target = bars.find((b) => b.t + intervalMs === targetClose && b.isClosed);
      if (!target) continue;
      const realizedReturn = target.c / f.anchorPrice - 1;
      const actualUp = realizedReturn > 0;
      const directionCorrect = actualUp === (f.directionProbUp >= 0.5);
      const insideP10P90 = realizedReturn >= f.quantiles.p10 && realizedReturn <= f.quantiles.p90;
      try {
        await this.db
          .insert(schema.forecastOutcomes)
          .values({ forecastId: f.id, realizedReturn, directionCorrect, insideP10P90, scoredAt: now })
          .onConflictDoNothing();
        state.pendingOutcomes.delete(id);
        this.ee.emit("outcome", { instrumentId: state.instrument.id, forecastId: id });
      } catch {
        // keep pending; retry on next bar close
      }
    }
  }

  private async getLastValidForecasts(state: InstrumentState, interval: "1m" | "5m"): Promise<Forecast[]> {
    try {
      const rows = await this.db
        .select()
        .from(schema.forecasts)
        .where(and(eq(schema.forecasts.instrumentId, state.instrument.id), eq(schema.forecasts.interval, interval), eq(schema.forecasts.status, "ok")))
        .orderBy(desc(schema.forecasts.asOf))
        .limit(24);
      const byHorizon = new Map<number, Forecast>();
      for (const r of rows) {
        const f = rowToForecast(r);
        if (!byHorizon.has(f.horizonMinutes)) byHorizon.set(f.horizonMinutes, f);
      }
      return [...byHorizon.values()].sort((a, b) => a.horizonMinutes - b.horizonMinutes);
    } catch {
      return [];
    }
  }

  async getForecastBundle(instrumentId: string, interval: "1m" | "5m"): Promise<ForecastBundle | null> {
    const state = await this.stateFor(instrumentId);
    const now = this.now();
    // Determine last closed bar for the interval.
    let closedBars = state.aggregator.getBars(interval, { includeForming: false, limit: 1500 });
    if (!closedBars.length) {
      const backfill = await this.provider.getBars({ instrumentId, interval: "1m", from: now - 10 * 86_400_000, to: now, limit: 6000 });
      state.aggregator.seed(rollupBars(backfill, interval, state.instrument.assetClass, state.instrument.timezone), null);
      closedBars = state.aggregator.getBars(interval, { includeForming: false, limit: 1500 });
    }
    const anchor = closedBars[closedBars.length - 1];
    const session = this.computeSessionInfo(state, now);
    const horizonSet = [...FORECAST_HORIZONS[interval]];
    const nextUpdateAt = this.nextBarCloseAt(state, interval, now, session);
    const generatedAt = Date.now();
    if (!anchor) {
      const lastValid = await this.getLastValidForecasts(state, interval);
      const forecasts: Forecast[] = horizonSet.map((h) => this.makeEmptyAbstain(state, interval, h, now, "insufficient_data"));
      const read = generateRead({ timezone: tzForRead(state.instrument), freshness: this.provider.freshness, phase: session.phase, forecasts, lastValid, nextUpdateAt });
      return { instrumentId, interval, anchorAsOf: null, generatedAt, horizonSet, forecasts, lastValid, nextUpdateAt, read, session };
    }
    const anchorAsOf = anchor.t + INTERVAL_MS[interval];
    const currentAnchorForecasts = horizonSet.map((h) => state.forecastCache.get(this.forecastCacheKey(instrumentId, interval, anchorAsOf, h))).filter((f): f is Forecast => Boolean(f));
    let forecasts: Forecast[];
    const canHaveLive = this.cfg.forecastEnabled && (state.instrument.assetClass === "crypto_spot" || session.phase === "open");
    if (canHaveLive && !session.stale && currentAnchorForecasts.length === horizonSet.length && currentAnchorForecasts.every((f) => f.status === "ok")) {
      forecasts = horizonSet.map((h) => state.forecastCache.get(this.forecastCacheKey(instrumentId, interval, anchorAsOf, h))!);
    } else {
      forecasts = await this.buildBundleForecasts(state, interval, anchorAsOf, closedBars, session, now);
      if (canHaveLive && !session.stale) {
        for (const f of forecasts) {
          const key = this.forecastCacheKey(instrumentId, interval, anchorAsOf, f.horizonMinutes);
          state.forecastCache.set(key, f);
        }
      }
    }
    let lastValid: Forecast[] = [];
    const anyOk = forecasts.some((f) => f.status === "ok");
    if (!anyOk) lastValid = await this.getLastValidForecasts(state, interval);
    const read = generateRead({
      timezone: tzForRead(state.instrument),
      freshness: this.provider.freshness,
      phase: state.instrument.assetClass === "crypto_spot" ? "24/7" : session.phase,
      stale: session.stale,
      staleSince: session.staleSince,
      forecasts,
      lastValid,
      technicals: this.getReadTechnicals(instrumentId, interval),
      nextUpdateAt: session.phase === "closed" || session.phase === "pre" || session.phase === "post" ? null : nextUpdateAt,
    });
    return {
      instrumentId,
      interval,
      anchorAsOf,
      generatedAt,
      horizonSet,
      forecasts,
      lastValid,
      nextUpdateAt: session.phase === "closed" || session.phase === "pre" || session.phase === "post" ? null : nextUpdateAt,
      read,
      session,
      ...(session.stale ? { stale: true } : {}),
    };
  }

  private makeEmptyAbstain(state: InstrumentState, interval: "1m" | "5m", horizon: ForecastHorizon, asOf: number, status: "abstain" | "insufficient_data", reason = "insufficient_data"): Forecast {
    const modelVersion = baselineVersion(state.instrument.assetClass, interval);
    return {
      id: `${state.instrument.id}|${interval}|${asOf}|${horizon}|${modelVersion}`,
      instrumentId: state.instrument.id,
      interval,
      asOf,
      horizonMinutes: horizon,
      modelKey: BASELINE_MODEL_KEY,
      modelVersion,
      status,
      reason,
      anchorPrice: null,
      directionProbUp: null,
      expectedReturnBps: null,
      quantiles: null,
      isIntrabar: false,
      trainingCutoff: null,
      sampleSize: null,
    };
  }

  private async buildBundleForecasts(
    state: InstrumentState,
    interval: "1m" | "5m",
    asOf: number,
    closedBars: Bar[],
    session: SessionInfo,
    now: number,
  ): Promise<Forecast[]> {
    const { instrument } = state;
    const modelVersion = baselineVersion(instrument.assetClass, interval);
    const created: Forecast[] = [];
    for (const horizon of FORECAST_HORIZONS[interval]) {
      const cached = state.forecastCache.get(this.forecastCacheKey(instrument.id, interval, asOf, horizon));
      if (cached && cached.status === "ok" && !session.stale && (instrument.assetClass === "crypto_spot" || session.phase === "open")) {
        created.push(cached);
        continue;
      }
      // Recompute with the current session/stale context (e.g., closed market or stale feed abstains / stale_data).
      const phase = instrument.assetClass === "crypto_spot" ? "24/7" : session.phase;
      const f = await this.computeForecastForHorizon(state, interval, horizon, asOf, closedBars, phase, session.stale ?? false);
      f.createdAt = now;
      if (this.cfg.forecastModelMode === "ml_if_champion" && f.status === "ok" && !state.pendingOutcomes.has(f.id)) {
        state.pendingOutcomes.set(f.id, f);
        void this.persistForecast(f).catch(() => {});
      }
      created.push(f);
    }
    return created;
  }

  private nextBarCloseAt(state: InstrumentState, interval: "1m" | "5m", now: number, session: SessionInfo): number | null {
    if (state.instrument.assetClass !== "crypto_spot" && session.phase !== "open") return null;
    const forming = state.aggregator.getFormingBar(interval);
    if (forming) return forming.t + INTERVAL_MS[interval];
    return (Math.floor(now / INTERVAL_MS[interval]) + 1) * INTERVAL_MS[interval];
  }

  getForecastCopyText(instrumentId: string, interval: "1m" | "5m", readText: string, bundle: ForecastBundle): string {
    const tz = this.states.get(instrumentId)?.instrument.timezone ?? "UTC";
    const tzUsed = tzForRead(this.states.get(instrumentId)!.instrument);
    return buildReadCopyText(
      {
        timezone: tzUsed,
        freshness: this.provider.freshness,
        phase: bundle.session.phase,
        forecasts: bundle.forecasts,
        lastValid: bundle.lastValid,
        nextUpdateAt: bundle.nextUpdateAt ?? bundle.forecasts[0]?.asOf ?? Date.now(),
      },
      readText,
    );
  }

  /** Latest forecast from cache for alerts (computes on demand from latest closed anchor). */
  async getLatestForecasts(instrumentId: string, interval: "1m" | "5m"): Promise<Forecast[]> {
    const bundle = await this.getForecastBundle(instrumentId, interval);
    return bundle?.forecasts ?? [];
  }

  /* ------------------------------------------------------------------ */
  /* Persistence                                                         */
  /* ------------------------------------------------------------------ */

  private async seedModelRegistry(): Promise<void> {
    const now = Date.now();
    const rows: Array<typeof schema.modelRegistry.$inferInsert> = [];
    for (const assetClass of ["us_equity", "crypto_spot"]) {
      for (const interval of ["1m", "5m"]) {
        rows.push({
          modelVersion: baselineVersion(assetClass, interval),
          modelKey: BASELINE_MODEL_KEY,
          assetClass,
          interval,
          status: "baseline",
          description: BASELINE_DESCRIPTION,
          featureSchemaVersion: "baseline.v1",
          trainingCutoff: null,
          metrics: {},
          limitations: [
            "Always-on transparent baseline; not a claim of predictive edge.",
            "Does not use an ML candidate; served when no candidate beats baseline out-of-sample on Brier score and pinball loss.",
            "Intraday only: equity trailing returns never span an overnight gap.",
            "Live scorecard accumulates graded out-of-sample forecasts; model performance varies.",
          ],
          evaluationWindow: { sampleSize: 0 },
          createdAt: now,
          promotedAt: null,
        });
      }
    }
    try {
      for (const r of rows) {
        await this.db.insert(schema.modelRegistry).values(r).onConflictDoNothing();
      }
    } catch {
      // table may not exist in isolated unit contexts; app runs migrations at boot
    }
  }

  private enqueuePersist(bar: Bar): void {
    this.persistQueue.push({ instrumentId: bar.instrumentId, bar });
    if (this.persistQueue.length > 500) void this.flushPersist();
  }

  private async persistSeedBars(rows: Bar[]): Promise<void> {
    try {
      for (let i = 0; i < rows.length; i += 400) {
        const chunk = rows.slice(i, i + 400).map((b) => this.barRow(b, "seed"));
        await this.db.insert(schema.bars).values(chunk).onConflictDoNothing();
      }
    } catch {
      // non-fatal; persistence retries happen on bar close
    }
  }

  private barRow(b: Bar, source: string): typeof schema.bars.$inferInsert {
    return {
      instrumentId: b.instrumentId,
      interval: b.interval,
      t: b.t,
      o: b.o,
      h: b.h,
      l: b.l,
      c: b.c,
      v: b.v,
      session: b.session,
      isClosed: b.isClosed,
      source,
      updatedAt: Date.now(),
    };
  }

  private async flushPersist(): Promise<void> {
    if (!this.persistQueue.length) return;
    const batch = this.persistQueue.splice(0, this.persistQueue.length);
    try {
      for (let i = 0; i < batch.length; i += 200) {
        const chunk = batch.slice(i, i + 200).map(({ bar }) => this.barRow(bar, this.provider.id));
        await this.db
          .insert(schema.bars)
          .values(chunk)
          .onConflictDoUpdate({
            target: [schema.bars.instrumentId, schema.bars.interval, schema.bars.t],
            set: {
              o: sql`excluded.o`,
              h: sql`excluded.h`,
              l: sql`excluded.l`,
              c: sql`excluded.c`,
              v: sql`excluded.v`,
              isClosed: sql`excluded.is_closed`,
              updatedAt: sql`excluded.updated_at`,
            },
          });
      }
    } catch (e) {
      // Requeue failed bars for a later flush (bounded).
      this.persistQueue.unshift(...batch.slice(-1000));
    }
  }

  private async persistForecast(f: Forecast): Promise<void> {
    await this.db
      .insert(schema.forecasts)
      .values({
        id: f.id,
        instrumentId: f.instrumentId,
        interval: f.interval,
        asOf: f.asOf,
        horizonMinutes: f.horizonMinutes,
        modelKey: f.modelKey,
        modelVersion: f.modelVersion,
        status: f.status,
        reason: f.reason ?? null,
        anchorPrice: f.anchorPrice,
        directionProbUp: f.directionProbUp,
        expectedReturnBps: f.expectedReturnBps,
        p10: f.quantiles?.p10 ?? null,
        p50: f.quantiles?.p50 ?? null,
        p90: f.quantiles?.p90 ?? null,
        isIntrabar: f.isIntrabar,
        trainingCutoff: f.trainingCutoff,
        sampleSize: f.sampleSize,
        fallback: f.fallback ?? false,
        createdAt: f.createdAt ?? Date.now(),
      })
      .onConflictDoNothing();
  }

  /* ------------------------------------------------------------------ */
  /* Model cards / scorecards                                            */
  /* ------------------------------------------------------------------ */

  async getModelCard(modelVersion: string): Promise<ModelCard | null> {
    const rows = await this.db.select().from(schema.modelRegistry).where(eq(schema.modelRegistry.modelVersion, modelVersion)).limit(1);
    const r = rows[0];
    if (!r) return null;
    return rowToModelCard(r);
  }

  async listModelCards(): Promise<ModelCard[]> {
    const rows = await this.db.select().from(schema.modelRegistry).orderBy(schema.modelRegistry.modelVersion);
    return rows.map(rowToModelCard);
  }

  async getScorecard(modelVersion?: string): Promise<Scorecard> {
    const versions = modelVersion
      ? [modelVersion]
      : FORECAST_INTERVALS.flatMap((i) => [baselineVersion("us_equity", i), baselineVersion("crypto_spot", i)]);
    const rows = await this.db
      .select({ f: schema.forecasts, o: schema.forecastOutcomes })
      .from(schema.forecastOutcomes)
      .innerJoin(schema.forecasts, eq(schema.forecasts.id, schema.forecastOutcomes.forecastId))
      .orderBy(desc(schema.forecastOutcomes.scoredAt))
      .limit(5000);
    const filtered = rows.filter((r) => versions.includes(r.f.modelVersion));
    if (!filtered.length) {
      return {
        modelVersion: modelVersion ?? versions.join(","),
        sampleSize: 0,
        windowSessions: 0,
        brierScore: null,
        baselineBrierScore: null,
        directionAccuracy: null,
        pinballLoss: null,
        baselinePinballLoss: null,
        intervalCoverage: null,
        calibration: [],
        lastUpdate: null,
        degraded: false,
      };
    }
    let brier = 0;
    let pinball = 0;
    let correct = 0;
    let covered = 0;
    let pinCount = 0;
    const calibrationBuckets = new Map<number, { predicted: number; observed: number; count: number }>();
    const sessions = new Set<string>();
    let lastUpdate = 0;
    for (const r of filtered) {
      const f = rowToForecast(r.f);
      const o = r.o;
      if (f.directionProbUp == null || f.quantiles == null) continue;
      const y = o.realizedReturn;
      const actual = y > 0 ? 1 : 0;
      brier += (f.directionProbUp - actual) ** 2;
      correct += o.directionCorrect ? 1 : 0;
      covered += o.insideP10P90 ? 1 : 0;
      const qs: Array<[number, number]> = [
        [0.1, f.quantiles.p10],
        [0.5, f.quantiles.p50],
        [0.9, f.quantiles.p90],
      ];
      for (const [q, pred] of qs) {
        pinball += y >= pred ? q * (y - pred) : (1 - q) * (pred - y);
        pinCount++;
      }
      const bucket = Math.min(4, Math.floor(f.directionProbUp * 5));
      const b = calibrationBuckets.get(bucket) ?? { predicted: 0, observed: 0, count: 0 };
      b.predicted += f.directionProbUp;
      b.observed += actual;
      b.count++;
      calibrationBuckets.set(bucket, b);
      sessions.add(dateKeyInTz(f.asOf, "UTC"));
      lastUpdate = Math.max(lastUpdate, o.scoredAt);
    }
    const n = filtered.length;
    const calibration = [...calibrationBuckets.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([bucket, v]) => ({ bucket: `${bucket * 20}-${bucket * 20 + 20}%`, predicted: v.predicted / v.count, observed: v.observed / v.count, count: v.count }));
    return {
      modelVersion: modelVersion ?? versions.join(","),
      sampleSize: n,
      windowSessions: sessions.size,
      brierScore: brier / n,
      baselineBrierScore: null,
      directionAccuracy: correct / n,
      pinballLoss: pinCount ? pinball / pinCount : null,
      baselinePinballLoss: null,
      intervalCoverage: covered / n,
      calibration,
      lastUpdate: lastUpdate || null,
      degraded: false,
    };
  }
}

function tzForRead(instrument: Instrument): string {
  return instrument.assetClass === "crypto_spot" ? "UTC" : instrument.timezone;
}

export function rowToForecast(r: typeof schema.forecasts.$inferSelect): Forecast {
  return {
    id: r.id,
    instrumentId: r.instrumentId,
    interval: r.interval as "1m" | "5m",
    asOf: Number(r.asOf),
    horizonMinutes: r.horizonMinutes as ForecastHorizon,
    modelKey: r.modelKey,
    modelVersion: r.modelVersion,
    status: r.status as Forecast["status"],
    ...(r.reason ? { reason: r.reason } : {}),
    anchorPrice: r.anchorPrice,
    directionProbUp: r.directionProbUp,
    expectedReturnBps: r.expectedReturnBps,
    quantiles: r.p10 != null && r.p50 != null && r.p90 != null ? { p10: r.p10, p50: r.p50, p90: r.p90 } : null,
    isIntrabar: r.isIntrabar,
    trainingCutoff: r.trainingCutoff != null ? Number(r.trainingCutoff) : null,
    sampleSize: r.sampleSize,
    ...(r.fallback ? { fallback: true } : {}),
    ...(r.createdAt != null ? { createdAt: Date.now() } : {}),
  };
}

export function rowToModelCard(r: typeof schema.modelRegistry.$inferSelect): ModelCard {
  return {
    modelVersion: r.modelVersion,
    modelKey: r.modelKey,
    assetClass: r.assetClass as ModelCard["assetClass"],
    interval: r.interval as ModelCard["interval"],
    status: r.status as ModelCard["status"],
    description: r.description,
    featureSchemaVersion: r.featureSchemaVersion,
    trainingCutoff: r.trainingCutoff != null ? Number(r.trainingCutoff) : null,
    createdAt: Number(r.createdAt),
    promotedAt: r.promotedAt != null ? Number(r.promotedAt) : null,
    metrics: r.metrics,
    limitations: r.limitations,
    evaluationWindow:
      typeof r.evaluationWindow === "object" && r.evaluationWindow !== null && "sampleSize" in r.evaluationWindow
        ? {
            from: typeof (r.evaluationWindow as Record<string, unknown>).from === "number" ? ((r.evaluationWindow as Record<string, unknown>).from as number) : null,
            to: typeof (r.evaluationWindow as Record<string, unknown>).to === "number" ? ((r.evaluationWindow as Record<string, unknown>).to as number) : null,
            sampleSize: Number((r.evaluationWindow as Record<string, unknown>).sampleSize ?? 0),
          }
        : undefined,
  };
}

export { PRESETS, SNAPSHOT_CONFIGS };
