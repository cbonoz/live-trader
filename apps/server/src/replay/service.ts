import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { FORECAST_HORIZONS, INTERVAL_MS } from "@livetrader/contracts";
import type {
  AssetClass,
  Bar,
  DataFreshness,
  Forecast,
  Instrument,
  RecapAvailability,
  RecapEvent,
  RecapEventKind,
  RecapResponse,
  WhatIfRequest,
  WhatIfResult,
} from "@livetrader/contracts";
import { computeSeries } from "@livetrader/indicators";
import { dateKeyInTz, getCalendarDay, nextTradingDay, previousTradingDay, sessionBounds, tradingDaysEndingAt, zonedTimeToUtc } from "../calendar/marketCalendar";
import { rollupBars } from "../aggregation/aggregator";
import { DemoProvider } from "../marketdata/demo";
import { computeBaselineForecast } from "../forecasts/baseline";
import { baselineVersion, rowToForecast, type MarketEngine } from "../engine/marketEngine";
import * as schema from "../db/schema";

export class RecapError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const REPLAY_WARMUP_1M = 500;

function addDaysUtc(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}
function utcDateKey(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

export interface LoadedSession {
  instrument: Instrument;
  date: string;
  interval: "1m" | "5m";
  timezone: string;
  sessionOpen: number;
  sessionClose: number;
  bars: Bar[];
  warmup: Bar[];
  combined: Bar[];
  dataSource: DataFreshness;
}

export class ReplayService {
  private recapCache = new Map<string, { forecasts: Forecast[]; events: RecapEvent[]; note: string; barsCount: number }>();

  constructor(private readonly engine: MarketEngine) {}

  get db() {
    return this.engine.dbh.db;
  }

  private tzFor(instrument: Instrument): string {
    return instrument.assetClass === "crypto_spot" ? "UTC" : instrument.timezone;
  }

  private async load1mRange(instrument: Instrument, from: number, to: number, limit: number): Promise<Bar[]> {
    const provider = this.engine.provider;
    if (provider instanceof DemoProvider) {
      // handled separately by date
      return [];
    }
    return provider.getBars({ instrumentId: instrument.id, interval: "1m", from, to, limit });
  }

  private demoProvider(): DemoProvider | null {
    const p = this.engine.provider;
    return p instanceof DemoProvider ? p : null;
  }

  /** Returns why a date has no recap data, or null when it looks loadable. */
  private dateIssue(instrument: Instrument, date: string): string | null {
    if (instrument.assetClass === "crypto_spot") return null;
    const day = getCalendarDay(date);
    if (!day.isTradingDay) {
      return day.holiday ? `Holiday (${day.holiday}) — no regular session` : "Weekend — no regular session";
    }
    return null;
  }

  private suggestedDate(instrument: Instrument, date: string): string {
    if (instrument.assetClass === "crypto_spot") return addDaysUtc(date, -1);
    // nearest prior trading day
    let d = date;
    for (let i = 0; i < 15; i++) {
      d = previousTradingDay(d);
      if (getCalendarDay(d).isTradingDay) return d;
    }
    return d;
  }

  async loadSession(instrumentId: string, date: string, interval: "1m" | "5m"): Promise<LoadedSession> {
    const instrument = await this.engine.getInstrument(instrumentId);
    if (!instrument) throw new RecapError("UNKNOWN_INSTRUMENT", `Unknown instrument: ${instrumentId}`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new RecapError("INVALID_DATE", "date must be YYYY-MM-DD");
    const issue = this.dateIssue(instrument, date);
    if (issue) throw new RecapError("UNAVAILABLE_DATE", `${issue}. Try ${this.suggestedDate(instrument, date)}.`);
    const tz = this.tzFor(instrument);
    const assetClass: AssetClass = instrument.assetClass;
    const demo = this.demoProvider();
    let sessionOpen: number;
    let sessionClose: number;
    let rawBars: Bar[] = [];
    let rawWarmup: Bar[] = [];
    if (assetClass === "crypto_spot") {
      const [y, m, d] = date.split("-").map(Number) as [number, number, number];
      sessionOpen = Date.UTC(y, m - 1, d);
      sessionClose = sessionOpen + 86_400_000;
      if (demo) {
        rawBars = demo.getFullDayBarsForDate(instrumentId, date);
        rawWarmup = demo.getFullDayBarsForDate(instrumentId, addDaysUtc(date, -1));
      } else {
        rawBars = await this.engine.provider.getBars({ instrumentId, interval: "1m", from: sessionOpen, to: sessionClose - 1, limit: 2000 });
        rawWarmup = await this.engine.provider.getBars({ instrumentId, interval: "1m", from: sessionOpen - 86_400_000, to: sessionOpen - 1, limit: 2000 });
      }
    } else {
      const bounds = sessionBounds(date, tz);
      sessionOpen = bounds.open;
      sessionClose = bounds.close;
      const warmupDates = tradingDaysEndingAt(previousTradingDay(date), 2);
      if (demo) {
        rawBars = demo.getFullDayBarsForDate(instrumentId, date).filter((b) => b.t >= bounds.open && b.t < bounds.close);
        rawWarmup = warmupDates.flatMap((d) => demo.getFullDayBarsForDate(instrumentId, d));
      } else {
        rawBars = await this.engine.provider.getBars({ instrumentId, interval: "1m", from: bounds.open, to: bounds.close - 1, limit: 2000 });
        rawWarmup = await this.engine.provider.getBars({ instrumentId, interval: "1m", from: bounds.open - 4 * 86_400_000, to: bounds.open - 1, limit: 3000 });
        rawWarmup = rawWarmup.filter((b) => b.t < bounds.open);
      }
    }
    rawBars = rawBars.filter((b) => b.t >= sessionOpen && b.t < sessionClose).sort((a, b) => a.t - b.t).map((b) => ({ ...b, isClosed: true }));
    rawWarmup = rawWarmup.filter((b) => b.t < sessionOpen).sort((a, b) => a.t - b.t);
    // Limit warm-up size; 5m needs fewer bars.
    const warm1m = rawWarmup.slice(interval === "1m" ? -REPLAY_WARMUP_1M : -Math.max(REPLAY_WARMUP_1M, 1200));
    const warmup = interval === "5m" ? rollupBars(warm1m, "5m", assetClass, tz).slice(-240) : warm1m;
    const bars = interval === "5m" ? rollupBars(rawBars, "5m", assetClass, tz) : rawBars;
    if (!bars.length) throw new RecapError("NO_DATA", `No session bars are available for ${instrument.symbol} on ${date}`);
    return {
      instrument,
      date,
      interval,
      timezone: tz,
      sessionOpen,
      sessionClose,
      bars,
      warmup,
      combined: [...warmup, ...bars],
      dataSource: this.engine.provider.freshness,
    };
  }

  async availability(instrumentId: string): Promise<RecapAvailability> {
    const instrument = await this.engine.getInstrument(instrumentId);
    if (!instrument) throw new RecapError("UNKNOWN_INSTRUMENT", `Unknown instrument: ${instrumentId}`);
    const now = this.engine.now();
    const tz = this.tzFor(instrument);
    const today = assetClassDate(instrument.assetClass, now, tz);
    const dates: RecapAvailability["dates"] = [];
    let defaultDate: string | null = null;
    const lastSessionDate = assetClassDate(instrument.assetClass, now, tz);
    if (instrument.assetClass === "crypto_spot") {
      for (let i = 1; i <= 10; i++) {
        const d = addDaysUtc(today, -i);
        dates.push({ date: d, available: true, bars: 1440 });
      }
      defaultDate = addDaysUtc(today, -1);
    } else {
      const days = tradingDaysEndingAt(today, 10);
      for (let i = days.length - 1; i >= 0; i--) {
        const d = days[i]!;
        const day = getCalendarDay(d);
        const bounds = sessionBounds(d, tz);
        const complete = d < today || now >= bounds.close;
        dates.push({ date: d, available: day.isTradingDay, bars: day.isTradingDay ? Math.floor((bounds.close - bounds.open) / 60_000) : 0 });
        if (day.isTradingDay && complete && !defaultDate) defaultDate = d;
      }
      // order ascending
      dates.sort((a, b) => a.date.localeCompare(b.date));
      // default = most recent completed trading session
      const completed = dates.filter((d) => d.available && (d.date < today || now >= sessionBounds(today, tz).close));
      defaultDate = completed.length ? completed[completed.length - 1]!.date : null;
    }
    return { instrumentId, dates, defaultDate, lastSessionDate };
  }

  private async forecastsForSession(loaded: LoadedSession): Promise<{ forecasts: Forecast[]; note: string }> {
    const { instrument, bars, warmup, interval, date, timezone } = loaded;
    const assetClass = instrument.assetClass;
    const horizonSet = FORECAST_HORIZONS[interval];
    const modelVersion = baselineVersion(assetClass, interval);
    const isDemo = this.demoProvider() != null;
    if (isDemo) {
      const out: Forecast[] = [];
      const rows: Array<typeof schema.forecasts.$inferInsert> = [];
      const intervalMs = INTERVAL_MS[interval];
      for (let j = 0; j < bars.length; j++) {
        const bar = bars[j]!;
        const asOf = bar.t + intervalMs;
        const gi = warmup.length + j; // index in combined
        const barsUpTo = loaded.combined.slice(0, gi + 1).filter((b) => b.isClosed);
        for (const h of horizonSet) {
          const f = computeBaselineForecast({
            instrumentId: instrument.id,
            horizonMinutes: h,
            asOf,
            bars: barsUpTo,
            ctx: { assetClass, interval, timezone, phase: assetClass === "crypto_spot" ? "24/7" : "open", enabled: true, modelVersion },
          });
          if (f.status !== "ok") continue;
          out.push(f);
          rows.push({
            id: f.id,
            instrumentId: f.instrumentId,
            interval: f.interval,
            asOf: f.asOf,
            horizonMinutes: f.horizonMinutes,
            modelKey: f.modelKey,
            modelVersion: f.modelVersion,
            status: f.status,
            reason: null,
            anchorPrice: f.anchorPrice,
            directionProbUp: f.directionProbUp,
            expectedReturnBps: f.expectedReturnBps,
            p10: f.quantiles?.p10 ?? null,
            p50: f.quantiles?.p50 ?? null,
            p90: f.quantiles?.p90 ?? null,
            isIntrabar: false,
            trainingCutoff: f.trainingCutoff,
            sampleSize: f.sampleSize,
            fallback: false,
            createdAt: Date.now(),
          });
        }
      }
      // Persist as versioned walk-forward artifacts (idempotent).
      try {
        for (let i = 0; i < rows.length; i += 300) {
          await this.db.insert(schema.forecasts).values(rows.slice(i, i + 300)).onConflictDoNothing();
        }
      } catch {
        // persistence failure doesn't invalidate deterministic artifacts in Demo Mode
      }
      return {
        forecasts: out,
        note: "Demo Mode: deterministic walk-forward baseline artifacts generated causally from bars closing at or before each as-of time (no lookahead). These are simulated historical forecasts, not a track record.",
      };
    }
    // Live providers: only forecasts that were actually stored when produced live are valid point-in-time artifacts.
    const rows = await this.db
      .select()
      .from(schema.forecasts)
      .where(and(eq(schema.forecasts.instrumentId, instrument.id), inArray(schema.forecasts.interval, ["1m", "5m"]), gte(schema.forecasts.asOf, loaded.sessionOpen), lte(schema.forecasts.asOf, loaded.sessionClose), eq(schema.forecasts.status, "ok")));
    const forecasts = rows
      .map(rowToForecast)
      .filter((f) => f.interval === interval)
      .sort((a, b) => a.asOf - b.asOf || a.horizonMinutes - b.horizonMinutes);
    return {
      forecasts,
      note: "Point-in-time forecasts are only those stored when produced live. No retrospective model is applied to past bars; missing bars show 'No historical forecast available for this bar'.",
    };
  }

  private buildEvents(loaded: LoadedSession, forecasts: Forecast[]): RecapEvent[] {
    const { instrument, date, bars, warmup, combined, interval, timezone } = loaded;
    const assetClass = instrument.assetClass;
    const ctx = { timezone };
    const rsi = computeSeries("rsi", { period: 14 }, combined, ctx).values.rsi!;
    const vwap = computeSeries("vwap", { bands: true }, combined, ctx).values.vwap!;
    const ema9 = computeSeries("ema", { period: 9 }, combined, ctx).values.ema!;
    const ema21 = computeSeries("ema", { period: 21 }, combined, ctx).values.ema!;
    const macd = computeSeries("macd", { fast: 12, slow: 26, signal: 9 }, combined, ctx).values;
    const atr = computeSeries("atr", { period: 14 }, combined, ctx).values.atr!;
    const events: RecapEvent[] = [];
    const intervalMs = INTERVAL_MS[interval];
    const off = warmup.length;
    const forecastsByAsOf = new Map<number, Forecast[]>();
    for (const f of forecasts) {
      const arr = forecastsByAsOf.get(f.asOf) ?? [];
      arr.push(f);
      forecastsByAsOf.set(f.asOf, arr);
    }
    const mk = (j: number, ruleId: string, kind: RecapEventKind, ruleText: string, directionHint?: RecapEvent["directionHint"], extra?: Partial<RecapEvent>): RecapEvent => {
      const bar = bars[j]!;
      const ts = bar.t + intervalMs;
      return {
        id: `${instrument.id}|${date}|${interval}|${ruleId}|${ts}`,
        instrumentId: instrument.id,
        sessionDate: date,
        ts,
        kind,
        ruleId,
        ruleText,
        ...(directionHint ? { directionHint } : {}),
        price: bar.c,
        interval,
        ...extra,
      };
    };
    // Opening range (first 15 minutes, 5m interval only)
    let orHigh: number | null = null;
    let orLow: number | null = null;
    let orbUpFired = false;
    let orbDownFired = false;
    for (let j = 0; j < bars.length; j++) {
      const gi = off + j;
      const bar = bars[j]!;
      const prevGi = gi - 1;
      if (interval === "5m") {
        if (j < 3) {
          orHigh = orHigh == null ? bar.h : Math.max(orHigh, bar.h);
          orLow = orLow == null ? bar.l : Math.min(orLow, bar.l);
        } else if (orHigh != null && orLow != null) {
          if (!orbUpFired && bar.c > orHigh) {
            orbUpFired = true;
            events.push(mk(j, "orb_up", "session", `Opening range breakout above first 15-minute high (${orHigh.toFixed(2)})`, "up"));
          } else if (!orbDownFired && bar.c < orLow) {
            orbDownFired = true;
            events.push(mk(j, "orb_down", "session", `Opening range breakdown below first 15-minute low (${orLow.toFixed(2)})`, "down"));
          }
        }
      }
      if (j >= 1) {
        const prevRsi = rsi[prevGi];
        const curRsi = rsi[gi];
        if (prevRsi != null && curRsi != null) {
          if (prevRsi >= 30 && curRsi < 30) events.push(mk(j, "rsi_cross_below_30", "momentum", "RSI(14) crosses below 30", "down"));
          if (prevRsi <= 70 && curRsi > 70) events.push(mk(j, "rsi_cross_above_70", "momentum", "RSI(14) crosses above 70", "up"));
        }
        const pClose = bars[j - 1]!.c;
        const pVwap = vwap[prevGi];
        const cVwap = vwap[gi];
        if (pVwap != null && cVwap != null) {
          if (pClose <= pVwap && bar.c > cVwap) events.push(mk(j, "close_cross_vwap_above", "trend", "Close crosses above session VWAP", "up"));
          if (pClose >= pVwap && bar.c < cVwap) events.push(mk(j, "close_cross_vwap_below", "trend", "Close crosses below session VWAP", "down"));
        }
        const p9 = ema9[prevGi];
        const p21 = ema21[prevGi];
        const c9 = ema9[gi];
        const c21 = ema21[gi];
        if (p9 != null && p21 != null && c9 != null && c21 != null) {
          if (p9 <= p21 && c9 > c21) events.push(mk(j, "ema_cross_bull", "trend", "EMA(9) crosses above EMA(21)", "up"));
          if (p9 >= p21 && c9 < c21) events.push(mk(j, "ema_cross_bear", "trend", "EMA(9) crosses below EMA(21)", "down"));
        }
        const pm = macd.macd![prevGi];
        const ps = macd.signal![prevGi];
        const cm = macd.macd![gi];
        const cs = macd.signal![gi];
        if (pm != null && ps != null && cm != null && cs != null) {
          if (pm <= ps && cm > cs) events.push(mk(j, "macd_cross_bull", "momentum", "MACD line crosses above signal", "up"));
          if (pm >= ps && cm < cs) events.push(mk(j, "macd_cross_bear", "momentum", "MACD line crosses below signal", "down"));
        }
      }
      // ATR expansion: current ATR > 25% above average of previous 20 ATR values
      const curAtr = atr[gi];
      if (curAtr != null && gi >= 21) {
        let sum = 0;
        let cnt = 0;
        for (let k = gi - 20; k < gi; k++) {
          const v = atr[k];
          if (v != null && Number.isFinite(v)) {
            sum += v;
            cnt++;
          }
        }
        if (cnt >= 10) {
          const avg = sum / cnt;
          if (avg > 0 && curAtr > avg * 1.25) events.push(mk(j, "atr_expansion", "volatility", "ATR(14) ≥ 25% above its 20-bar average"));
        }
      }
      // Forecast events
      const asOf = bar.t + intervalMs;
      for (const f of forecastsByAsOf.get(asOf) ?? []) {
        if (f.status !== "ok" || f.directionProbUp == null) continue;
        const pct = Math.round(f.directionProbUp * 100);
        if (f.directionProbUp >= 0.6) {
          events.push(mk(j, "forecast_prob_high", "forecast", `${f.interval} baseline ${f.horizonMinutes}m P(up) ${pct}% ≥ 60%`, "up", { relatedForecastId: f.id }));
        } else if (f.directionProbUp <= 0.4) {
          events.push(mk(j, "forecast_prob_low", "forecast", `${f.interval} baseline ${f.horizonMinutes}m P(up) ${pct}% ≤ 40%`, "down", { relatedForecastId: f.id }));
        }
      }
    }
    events.sort((a, b) => a.ts - b.ts || a.ruleId.localeCompare(b.ruleId));
    return events;
  }

  async recap(instrumentId: string, date: string, interval: "1m" | "5m" = "1m", session: "regular" | "extended" | "all" = "regular"): Promise<RecapResponse> {
    const loaded = await this.loadSession(instrumentId, date, interval);
    const cacheKey = `${instrumentId}|${date}|${interval}`;
    const cached = this.recapCache.get(cacheKey);
    let forecasts: Forecast[];
    let events: RecapEvent[];
    let note: string;
    if (cached && cached.barsCount === loaded.bars.length) {
      forecasts = cached.forecasts;
      events = cached.events;
      note = cached.note;
    } else {
      const generated = await this.forecastsForSession(loaded);
      forecasts = generated.forecasts;
      note = generated.note;
      events = this.buildEvents(loaded, forecasts);
      if (this.recapCache.size > 24) this.recapCache.clear();
      this.recapCache.set(cacheKey, { forecasts, events, note, barsCount: loaded.bars.length });
    }
    return {
      instrumentId,
      sessionDate: date,
      interval,
      session,
      timezone: loaded.timezone,
      available: true,
      bars: loaded.bars,
      warmupBars: loaded.warmup,
      forecasts,
      events,
      optionChainAvailable: false,
      pointInTimeNote: note,
      dataSource: loaded.dataSource,
    };
  }

  async whatIf(req: WhatIfRequest): Promise<WhatIfResult> {
    const loaded = await this.loadSession(req.instrumentId, req.date, req.interval);
    const { instrument, bars, combined, warmup, interval, timezone } = loaded;
    const assetClass = instrument.assetClass;
    const intervalMs = INTERVAL_MS[interval];
    // Signal bar is the session bar whose close time is req.eventTs.
    const sigIdx = bars.findIndex((b) => b.t + intervalMs === req.eventTs);
    if (sigIdx < 0) throw new RecapError("EVENT_NOT_FOUND", "No session bar closes at the requested eventTs");
    const entryIdx = sigIdx + 1;
    if (entryIdx >= bars.length) throw new RecapError("NO_NEXT_BAR", "Not enough bars for a next-bar-open entry");
    const entryBar = bars[entryIdx]!;
    const slippageBps = req.slippageBps ?? (assetClass === "crypto_spot" ? 5 : 2);
    const feeBps = req.feeBps ?? 0;
    const commissionPerTrade = req.commissionPerTrade ?? 0;
    const slip = slippageBps / 10_000;
    const sign = req.direction === "long" ? 1 : -1;
    // Entry at next bar's open plus slippage against the position.
    const entryPrice = req.direction === "long" ? entryBar.o * (1 + slip) : entryBar.o * (1 - slip);
    if (!(entryPrice > 0)) throw new RecapError("INVALID_PRICE", "Entry price is invalid");
    const qty = req.sizeType === "shares" ? req.size : req.size / entryPrice;
    if (!(qty > 0) || !Number.isFinite(qty)) throw new RecapError("INVALID_SIZE", "Size must be positive");

    let exitIdx = -1;
    let rawExit = NaN;
    let exitReason = "";
    let exitFloor: number | null = null;
    let exitCeil: number | null = null;
    const rule = req.exitRule;
    if (rule.type === "bars") {
      exitIdx = Math.min(bars.length - 1, entryIdx + rule.bars - 1);
      rawExit = bars[exitIdx]!.c;
      exitReason = `Exit at close of bar ${rule.bars} held bar${rule.bars > 1 ? "s" : ""}`;
    } else if (rule.type === "manual") {
      const idx = bars.findIndex((b, i) => i >= entryIdx && b.t + intervalMs >= rule.exitTs);
      if (idx < 0) throw new RecapError("INVALID_EXIT", "manual exitTs is after the session or before the entry bar");
      exitIdx = idx;
      rawExit = bars[idx]!.c;
      exitReason = "Manual exit at bar close";
    } else {
      // Target/stop based on ATR at the signal bar close (causal: uses bars up to signal bar).
      const atrAll = computeSeries("atr", { period: 14 }, combined, { timezone }).values.atr!;
      const gi = warmup.length + sigIdx;
      const atrVal = atrAll[gi];
      if (atrVal == null || !Number.isFinite(atrVal) || atrVal <= 0) throw new RecapError("INSUFFICIENT_WARMUP", "ATR is not available at the signal bar; cannot evaluate target/stop");
      const targetMult = rule.targetAtr ?? 2;
      const stopMult = rule.stopAtr ?? 1.5;
      const maxBars = rule.maxBars ?? 60;
      const targetPrice = req.direction === "long" ? entryPrice + targetMult * atrVal : entryPrice - targetMult * atrVal;
      const stopPrice = req.direction === "long" ? entryPrice - stopMult * atrVal : entryPrice + stopMult * atrVal;
      for (let i = entryIdx; i <= Math.min(bars.length - 1, entryIdx + maxBars - 1); i++) {
        const b = bars[i]!;
        const stopHit = req.direction === "long" ? b.l <= stopPrice : b.h >= stopPrice;
        const targetHit = req.direction === "long" ? b.h >= targetPrice : b.l <= targetPrice;
        if (stopHit) {
          // Conservative: if stop and target both touched in the same bar without tick data, assume stop first.
          exitIdx = i;
          rawExit = stopPrice;
          exitReason = targetHit ? "Stop hit (same-bar target/stop ambiguity resolved as stop-first)" : "Stop hit";
          break;
        }
        if (targetHit) {
          exitIdx = i;
          rawExit = targetPrice;
          exitReason = "Target hit";
          break;
        }
      }
      if (exitIdx < 0) {
        exitIdx = Math.min(bars.length - 1, entryIdx + maxBars - 1);
        rawExit = bars[exitIdx]!.c;
        exitReason = `Neither target nor stop hit within ${maxBars} bars; exit at bar close`;
      }
      exitFloor = stopPrice;
      exitCeil = targetPrice;
    }
    if (!Number.isFinite(rawExit) || rawExit <= 0) throw new RecapError("INVALID_EXIT", "Unable to determine an exit price");
    const exitPrice = req.direction === "long" ? rawExit * (1 - slip) : rawExit * (1 + slip);
    const entryNotional = qty * entryPrice;
    const exitNotional = qty * exitPrice;
    const grossPnl = sign * (exitNotional - entryNotional);
    const fees = commissionPerTrade * 2 + (feeBps / 10_000) * (entryNotional + exitNotional);
    const netPnl = grossPnl - fees;
    const returnPct = (netPnl / entryNotional) * 100;
    let maxHigh = -Infinity;
    let minLow = Infinity;
    for (let i = entryIdx; i <= exitIdx; i++) {
      maxHigh = Math.max(maxHigh, bars[i]!.h);
      minLow = Math.min(minLow, bars[i]!.l);
    }
    const mfePct = req.direction === "long" ? ((maxHigh - entryPrice) / entryPrice) * 100 : ((entryPrice - minLow) / entryPrice) * 100;
    const maePct = req.direction === "long" ? ((minLow - entryPrice) / entryPrice) * 100 : ((entryPrice - maxHigh) / entryPrice) * 100;
    const notes: string[] = [
      "Hypothetical replay using historical data. Hindsight simulation, not a track record.",
      "Entry is the next bar's open after the signal close plus slippage — never the signal bar's close.",
      "Exit fills apply slippage against the position; fees are explicit.",
      rule.type === "target_stop" ? "Same-bar stop/target ambiguity is resolved as stop-first (conservative, no tick data)." : "Exit rule is deterministic from bar timestamps/closes.",
      `Slippage ${slippageBps} bps; fees ${feeBps} bps of notional + $${commissionPerTrade.toFixed(2)} commission per trade.`,
      `Size ${req.sizeType === "dollars" ? `$${req.size}` : `${req.size} shares/units`} (${qty.toFixed(6)} units).`,
    ];
    if (exitFloor != null && exitCeil != null) notes.push(`Target/stop reference levels: ${exitCeil.toFixed(4)} / ${exitFloor.toFixed(4)}`);
    return {
      instrumentId: req.instrumentId,
      date: req.date,
      interval,
      ruleId: req.ruleId,
      eventTs: req.eventTs,
      direction: req.direction,
      entryTs: entryBar.t,
      entryPrice,
      exitTs: bars[exitIdx]!.t,
      exitPrice,
      qty,
      entryNotional,
      exitNotional,
      fees,
      grossPnl,
      netPnl,
      returnPct,
      mfePct,
      maePct,
      barsHeld: exitIdx - entryIdx + 1,
      exitReason,
      slippageBps,
      feeBps,
      notes,
      hypothetical: true,
      optionsAvailable: false,
      optionsNote: "Options what-if is disabled: no licensed historical options-chain data is configured. Prices are never synthesized.",
    };
  }
}

function assetClassDate(assetClass: AssetClass, ts: number, tz: string): string {
  if (assetClass === "crypto_spot") return utcDateKey(ts);
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ts));
}

export { zonedTimeToUtc, nextTradingDay, dateKeyInTz };
