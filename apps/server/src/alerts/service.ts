import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { FORECAST_HORIZONS } from "@livetrader/contracts";
import type { Alert, AlertCreate, AlertEvent, AlertKind, AlertParams, AlertUpdate, Forecast, Quote } from "@livetrader/contracts";
import type { DbHandle } from "../db/client";
import * as schema from "../db/schema";
import type { MarketEngine } from "../engine/marketEngine";
import { formatTime } from "@livetrader/forecast-narrative";

export class AlertValidationError extends Error {}

const ALERT_KINDS: AlertKind[] = ["price_cross", "pct_move", "vwap_cross", "rsi", "macd_cross", "volume_spike", "forecast_prob"];

function num(params: AlertParams, key: string, fallback?: number): number {
  const v = params[key];
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (fallback !== undefined) return fallback;
  throw new AlertValidationError(`Missing numeric parameter: ${key}`);
}
function str(params: AlertParams, key: string, fallback?: string): string {
  const v = params[key];
  if (typeof v === "string") return v;
  if (fallback !== undefined) return fallback;
  throw new AlertValidationError(`Missing parameter: ${key}`);
}

export function validateAlertParams(kind: AlertKind, raw: AlertParams): AlertParams {
  if (!ALERT_KINDS.includes(kind)) throw new AlertValidationError(`Unsupported alert kind: ${kind}`);
  switch (kind) {
    case "price_cross": {
      const level = num(raw, "level");
      if (level <= 0) throw new AlertValidationError("level must be a positive number");
      const direction = str(raw, "direction", "either");
      if (!["above", "below", "either"].includes(direction)) throw new AlertValidationError("direction must be above, below, or either");
      return { level, direction };
    }
    case "pct_move": {
      const thresholdPct = num(raw, "thresholdPct");
      if (thresholdPct <= 0 || thresholdPct > 100) throw new AlertValidationError("thresholdPct must be in (0, 100]");
      return { thresholdPct };
    }
    case "vwap_cross": {
      const direction = str(raw, "direction", "either");
      if (!["above", "below", "either"].includes(direction)) throw new AlertValidationError("direction must be above, below, or either");
      return { direction };
    }
    case "rsi": {
      const period = num(raw, "period", 14);
      if (period !== 14) throw new AlertValidationError("Only RSI(14) is supported for alerts in v1");
      const operator = str(raw, "operator", "above");
      if (!["above", "below", "cross_above", "cross_below"].includes(operator)) throw new AlertValidationError("operator must be above, below, cross_above, or cross_below");
      const threshold = num(raw, "threshold");
      if (threshold <= 0 || threshold >= 100) throw new AlertValidationError("RSI threshold must be in (0, 100)");
      return { period, operator, threshold };
    }
    case "macd_cross": {
      const direction = str(raw, "direction", "bullish");
      if (!["bullish", "bearish"].includes(direction)) throw new AlertValidationError("direction must be bullish or bearish");
      return { direction };
    }
    case "volume_spike": {
      const multiple = num(raw, "multiple", 2);
      if (multiple <= 0 || multiple > 100) throw new AlertValidationError("multiple must be in (0, 100]");
      const period = num(raw, "period", 20);
      if (period !== 20) throw new AlertValidationError("Only 20-bar volume average is supported in v1");
      return { multiple, period };
    }
    case "forecast_prob": {
      const interval = str(raw, "interval", "1m");
      if (interval !== "1m" && interval !== "5m") throw new AlertValidationError("interval must be 1m or 5m");
      const horizonMinutes = num(raw, "horizonMinutes");
      if (!(FORECAST_HORIZONS[interval] as readonly number[]).includes(horizonMinutes)) throw new AlertValidationError(`horizonMinutes must be one of ${FORECAST_HORIZONS[interval].join(", ")} for ${interval}`);
      const operator = str(raw, "operator", "gte");
      if (!["gte", "lte"].includes(operator)) throw new AlertValidationError("operator must be gte or lte");
      const threshold = num(raw, "threshold");
      if (threshold < 0 || threshold > 1) throw new AlertValidationError("threshold must be between 0 and 1 (probability)");
      return { interval, horizonMinutes, operator, threshold };
    }
  }
}

const OPERATOR_TEXT: Record<string, string> = {
  above: "above",
  below: "below",
  cross_above: "crossing above",
  cross_below: "crossing below",
  gte: "≥",
  lte: "≤",
};

export function buildRuleText(symbol: string, kind: AlertKind, params: AlertParams): string {
  switch (kind) {
    case "price_cross": {
      const dir = str(params, "direction", "either");
      return `${symbol} crosses ${dir === "either" ? "" : dir + " "}${num(params, "level").toFixed(num(params, "level") >= 1000 ? 2 : 2)}`;
    }
    case "pct_move":
      return `${symbol} % change reaches ±${num(params, "thresholdPct")}% vs prior close`;
    case "vwap_cross": {
      const dir = str(params, "direction", "either");
      return `${symbol} crosses ${dir === "either" ? "" : dir + " "}session VWAP`;
    }
    case "rsi":
      return `${symbol} RSI(14) ${OPERATOR_TEXT[str(params, "operator", "above")] ?? "above"} ${num(params, "threshold")}`;
    case "macd_cross":
      return `${symbol} MACD ${str(params, "direction", "bullish")} cross`;
    case "volume_spike":
      return `${symbol} volume ≥ ${num(params, "multiple", 2)}× ${num(params, "period", 20)}-bar average`;
    case "forecast_prob":
      return `${symbol} ${str(params, "interval", "1m")} forecast P(up) ${OPERATOR_TEXT[str(params, "operator", "gte")] ?? "≥"} ${num(params, "threshold")} (${num(params, "horizonMinutes")}m horizon)`;
  }
}

interface AlertEvalState {
  lastPrice: number | null;
  lastClose: number | null;
  lastVwap: number | null;
  lastRsi: number | null;
  lastMacd: number | null;
  lastSignal: number | null;
}

export class AlertsService {
  private unsubs: Array<() => void> = [];
  private evalState = new Map<string, AlertEvalState>();
  private started = false;

  constructor(
    private readonly engine: MarketEngine,
    private readonly dbh: DbHandle,
  ) {}

  get db() {
    return this.dbh.db;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.unsubs.push(this.engine.on("quote", (ev: { instrumentId: string; quote: Quote }) => void this.onQuote(ev.instrumentId, ev.quote)));
    this.unsubs.push(this.engine.on("bar_close", (ev: { instrumentId: string; interval: string; bar: { t: number; c: number } }) => void this.onBarClose(ev.instrumentId, ev.interval, ev.bar)));
    this.unsubs.push(this.engine.on("forecast", (ev: { instrumentId: string; forecast: Forecast }) => void this.onForecast(ev.instrumentId, ev.forecast)));
  }

  stop(): void {
    for (const u of this.unsubs) u();
    this.unsubs = [];
    this.started = false;
  }

  private rowToAlert(r: typeof schema.alerts.$inferSelect): Alert {
    return {
      id: r.id,
      instrumentId: r.instrumentId,
      kind: r.kind as AlertKind,
      params: r.params as AlertParams,
      oneShot: r.oneShot,
      cooldownSec: r.cooldownSec,
      status: r.status as Alert["status"],
      ruleText: r.ruleText,
      createdAt: Number(r.createdAt),
      triggeredAt: r.triggeredAt != null ? Number(r.triggeredAt) : null,
      expiresAt: r.expiresAt != null ? Number(r.expiresAt) : null,
    };
  }

  private rowToEvent(r: typeof schema.alertEvents.$inferSelect): AlertEvent {
    return {
      id: r.id,
      alertId: r.alertId,
      instrumentId: r.instrumentId,
      kind: r.kind as AlertKind,
      triggeredAt: Number(r.triggeredAt),
      triggerTs: Number(r.triggerTs),
      triggerPrice: r.triggerPrice,
      context: r.context,
      dedupeKey: r.dedupeKey,
      message: r.message,
      deliveredAt: r.deliveredAt != null ? Number(r.deliveredAt) : null,
    };
  }

  async list(instrumentId?: string): Promise<Alert[]> {
    const q = instrumentId
      ? this.db.select().from(schema.alerts).where(eq(schema.alerts.instrumentId, instrumentId)).orderBy(desc(schema.alerts.createdAt))
      : this.db.select().from(schema.alerts).orderBy(desc(schema.alerts.createdAt));
    const rows = await q;
    return rows.map((r) => this.rowToAlert(r));
  }

  async listEvents(limit = 100, alertId?: string): Promise<AlertEvent[]> {
    const q = alertId
      ? this.db.select().from(schema.alertEvents).where(eq(schema.alertEvents.alertId, alertId)).orderBy(desc(schema.alertEvents.triggeredAt)).limit(Math.min(500, limit))
      : this.db.select().from(schema.alertEvents).orderBy(desc(schema.alertEvents.triggeredAt)).limit(Math.min(500, limit));
    const rows = await q;
    return rows.map((r) => this.rowToEvent(r));
  }

  async create(input: AlertCreate): Promise<Alert> {
    const instrument = await this.engine.getInstrument(input.instrumentId);
    if (!instrument) throw new AlertValidationError(`Unknown instrument: ${input.instrumentId}`);
    const params = validateAlertParams(input.kind, input.params);
    const ruleText = buildRuleText(instrument.symbol, input.kind, params);
    const now = Date.now();
    const row: typeof schema.alerts.$inferInsert = {
      id: randomUUID(),
      instrumentId: input.instrumentId,
      kind: input.kind,
      params,
      oneShot: input.oneShot,
      cooldownSec: input.cooldownSec,
      status: "active",
      ruleText,
      createdAt: now,
      triggeredAt: null,
      expiresAt: input.expiresAt ?? null,
    };
    await this.db.insert(schema.alerts).values(row);
    this.evalState.set(row.id, { lastPrice: null, lastClose: null, lastVwap: null, lastRsi: null, lastMacd: null, lastSignal: null });
    await this.db.insert(schema.auditEvents).values({ id: randomUUID(), action: "alert_created", actor: "owner", payload: { alertId: row.id, instrumentId: input.instrumentId, kind: input.kind, ruleText }, createdAt: now });
    return this.rowToAlert(row as typeof schema.alerts.$inferSelect);
  }

  async update(id: string, patch: AlertUpdate): Promise<Alert | null> {
    const rows = await this.db.select().from(schema.alerts).where(eq(schema.alerts.id, id)).limit(1);
    const cur = rows[0];
    if (!cur) return null;
    const set: Partial<typeof schema.alerts.$inferInsert> = {};
    if (patch.status) set.status = patch.status;
    if (patch.cooldownSec != null) set.cooldownSec = patch.cooldownSec;
    if (patch.params) {
      const params = validateAlertParams(cur.kind as AlertKind, patch.params);
      const instrument = await this.engine.getInstrument(cur.instrumentId);
      set.params = params;
      set.ruleText = buildRuleText(instrument?.symbol ?? cur.instrumentId, cur.kind as AlertKind, params);
    }
    if (Object.keys(set).length) await this.db.update(schema.alerts).set(set).where(eq(schema.alerts.id, id));
    const updated = await this.db.select().from(schema.alerts).where(eq(schema.alerts.id, id)).limit(1);
    return updated[0] ? this.rowToAlert(updated[0]) : null;
  }

  async delete(id: string): Promise<boolean> {
    const res = await this.db.delete(schema.alerts).where(eq(schema.alerts.id, id)).returning({ id: schema.alerts.id });
    this.evalState.delete(id);
    return res.length > 0;
  }

  private async activeAlerts(instrumentId: string): Promise<Array<typeof schema.alerts.$inferSelect>> {
    const now = Date.now();
    const rows = await this.db
      .select()
      .from(schema.alerts)
      .where(and(eq(schema.alerts.instrumentId, instrumentId), eq(schema.alerts.status, "active")));
    return rows.filter((r) => r.expiresAt == null || Number(r.expiresAt) > now);
  }

  private stateFor(id: string): AlertEvalState {
    let s = this.evalState.get(id);
    if (!s) {
      s = { lastPrice: null, lastClose: null, lastVwap: null, lastRsi: null, lastMacd: null, lastSignal: null };
      this.evalState.set(id, s);
    }
    return s;
  }

  private freshMarket(instrumentId: string): boolean {
    const ctx = this.engine.getTradingContext(instrumentId);
    if (!ctx) return false;
    if (ctx.stale) return false;
    if (ctx.instrument.assetClass === "crypto_spot") return true;
    return ctx.session.phase === "open" && ctx.session.isRegularOpen && !ctx.session.stale;
  }

  private async trigger(
    alert: typeof schema.alerts.$inferSelect,
    opts: { triggerTs: number; triggerPrice: number; message: string; context: Record<string, unknown>; dedupeKey: string },
  ): Promise<void> {
    const now = Date.now();
    const eventRow: typeof schema.alertEvents.$inferInsert = {
      id: randomUUID(),
      alertId: alert.id,
      instrumentId: alert.instrumentId,
      kind: alert.kind,
      triggeredAt: now,
      triggerTs: opts.triggerTs,
      triggerPrice: opts.triggerPrice,
      context: opts.context,
      dedupeKey: opts.dedupeKey,
      message: opts.message,
      deliveredAt: now,
    };
    const inserted = await this.db.insert(schema.alertEvents).values(eventRow).onConflictDoNothing().returning({ id: schema.alertEvents.id });
    if (!inserted.length) return; // deduped
    if (alert.oneShot) {
      await this.db.update(schema.alerts).set({ status: "triggered", triggeredAt: now }).where(eq(schema.alerts.id, alert.id));
    }
    this.engine.ee.emit("alert_event", this.rowToEvent(eventRow as typeof schema.alertEvents.$inferSelect));
  }

  private async onQuote(instrumentId: string, quote: Quote): Promise<void> {
    try {
      const alerts = await this.activeAlerts(instrumentId);
      if (!alerts.length) return;
      if (!this.freshMarket(instrumentId)) return;
      const instrument = await this.engine.getInstrument(instrumentId);
      const symbol = instrument?.symbol ?? instrumentId;
      const now = this.engine.now();
      for (const alert of alerts) {
        const params = alert.params as AlertParams;
        const st = this.stateFor(alert.id);
        const kind = alert.kind as AlertKind;
        if (kind === "price_cross") {
          const level = num(params, "level");
          const direction = str(params, "direction", "either");
          const prev = st.lastPrice;
          st.lastPrice = quote.last;
          if (prev == null) continue;
          const crossedUp = prev < level && quote.last >= level;
          const crossedDown = prev > level && quote.last <= level;
          if ((direction === "either" || direction === "above") && crossedUp) {
            await this.fireQuote(alert, symbol, quote, crossedUp ? `crossed above ${level}` : `crossed below ${level}`, now, "price_cross");
          } else if ((direction === "either" || direction === "below") && crossedDown) {
            await this.fireQuote(alert, symbol, quote, `crossed below ${level}`, now, "price_cross");
          }
        } else if (kind === "pct_move") {
          const threshold = num(params, "thresholdPct");
          const hit = Math.abs(quote.changePct) >= threshold;
          if (hit) {
            const bucket = alert.oneShot ? "once" : String(Math.floor(now / Math.max(1, alert.cooldownSec) / 1000));
            await this.fireQuote(alert, symbol, quote, `moved ${quote.changePct >= 0 ? "+" : ""}${quote.changePct.toFixed(2)}% vs prior close (threshold ±${threshold}%)`, now, "pct_move", bucket);
          }
        }
      }
    } catch {
      // alert evaluation must never break the tick path
    }
  }

  private async fireQuote(alert: typeof schema.alerts.$inferSelect, symbol: string, quote: Quote, detail: string, now: number, kind: AlertKind, bucket?: string): Promise<void> {
    const dedupeKey = `${alert.id}:${bucket ?? (alert.oneShot ? "once" : String(Math.floor(now / Math.max(1, alert.cooldownSec) / 1000)))}`;
    const tzTime = formatTime(now, "America/New_York", true);
    await this.trigger(alert, {
      triggerTs: quote.ts,
      triggerPrice: quote.last,
      dedupeKey,
      message: `${symbol}: ${alert.ruleText} — ${detail} at ${quote.last} (${tzTime} ET). Observation only, not an order.`,
      context: { kind, last: quote.last, changePct: quote.changePct, bid: quote.bid, ask: quote.ask, freshness: quote.freshness, source: quote.freshness === "demo" ? "demo" : "live", ruleText: alert.ruleText },
    });
  }

  private async onBarClose(instrumentId: string, interval: string, bar: { t: number; c: number }): Promise<void> {
    try {
      const alerts = await this.activeAlerts(instrumentId);
      if (!alerts.length) return;
      const needBarKinds = alerts.filter((a) => ["vwap_cross", "rsi", "macd_cross", "volume_spike"].includes(a.kind));
      if (!needBarKinds.length) return;
      if (!this.freshMarket(instrumentId)) return;
      // Only evaluate on the 1m bar close for intraday alert kinds; higher intervals would duplicate the same crossing.
      if (interval !== "1m") return;
      const snap = this.engine.getIndicatorSnapshot(instrumentId, "1m", false);
      if (!snap) return;
      const instrument = await this.engine.getInstrument(instrumentId);
      const symbol = instrument?.symbol ?? instrumentId;
      const now = this.engine.now();
      const closeTs = bar.t + 60_000;
      const vwap = snap.values["vwap"]?.vwap ?? null;
      const rsi = snap.values["rsi:14"]?.rsi ?? null;
      const macd = snap.values["macd:12:26:9"]?.macd ?? null;
      const signal = snap.values["macd:12:26:9"]?.signal ?? null;
      const volume = snap.values["volume:20"]?.volume ?? null;
      const volumeMa = snap.values["volume:20"]?.volumeMa ?? null;
      for (const alert of needBarKinds) {
        const params = alert.params as AlertParams;
        const st = this.stateFor(alert.id);
        const kind = alert.kind as AlertKind;
        const dedupeKey = `${alert.id}:bar:${closeTs}`;
        const baseContext = { kind, source: instrument?.assetClass === "crypto_spot" ? "live" : "live", barT: bar.t, barCloseTs: closeTs, close: bar.c, ruleText: alert.ruleText };
        if (kind === "vwap_cross" && vwap != null) {
          const dir = str(params, "direction", "either");
          const prevClose = st.lastClose;
          const prevVwap = st.lastVwap;
          st.lastClose = bar.c;
          st.lastVwap = vwap;
          if (prevClose == null || prevVwap == null) continue;
          const crossedUp = prevClose <= prevVwap && bar.c > vwap;
          const crossedDown = prevClose >= prevVwap && bar.c < vwap;
          if ((dir === "either" || dir === "above") && crossedUp) {
            await this.trigger(alert, { triggerTs: closeTs, triggerPrice: bar.c, dedupeKey, message: `${symbol}: ${alert.ruleText} — close ${bar.c} crossed above VWAP ${vwap.toFixed(2)}. Observation only, not an order.`, context: { ...baseContext, vwap, prevClose, prevVwap } });
          } else if ((dir === "either" || dir === "below") && crossedDown) {
            await this.trigger(alert, { triggerTs: closeTs, triggerPrice: bar.c, dedupeKey, message: `${symbol}: ${alert.ruleText} — close ${bar.c} crossed below VWAP ${vwap.toFixed(2)}. Observation only, not an order.`, context: { ...baseContext, vwap, prevClose, prevVwap } });
          }
        } else if (kind === "rsi" && rsi != null) {
          const operator = str(params, "operator", "above");
          const threshold = num(params, "threshold");
          const prev = st.lastRsi;
          st.lastRsi = rsi;
          let hit = false;
          if (operator === "above") hit = rsi > threshold;
          else if (operator === "below") hit = rsi < threshold;
          else if (prev != null && operator === "cross_above") hit = prev <= threshold && rsi > threshold;
          else if (prev != null && operator === "cross_below") hit = prev >= threshold && rsi < threshold;
          else continue;
          if (hit) {
            // For state conditions on bars, one-shot dedupe is fine; repeat dedupes per bar close.
            await this.trigger(alert, { triggerTs: closeTs, triggerPrice: bar.c, dedupeKey: operator === "above" || operator === "below" ? `${alert.id}:bar:${closeTs}` : dedupeKey, message: `${symbol}: ${alert.ruleText} — RSI(14) is ${rsi.toFixed(1)}. Observation only, not an order.`, context: { ...baseContext, rsi, threshold, operator } });
          }
        } else if (kind === "macd_cross" && macd != null && signal != null) {
          const dir = str(params, "direction", "bullish");
          const prevMacd = st.lastMacd;
          const prevSignal = st.lastSignal;
          st.lastMacd = macd;
          st.lastSignal = signal;
          if (prevMacd == null || prevSignal == null) continue;
          const bull = prevMacd <= prevSignal && macd > signal;
          const bear = prevMacd >= prevSignal && macd < signal;
          if ((dir === "bullish" && bull) || (dir === "bearish" && bear)) {
            await this.trigger(alert, { triggerTs: closeTs, triggerPrice: bar.c, dedupeKey, message: `${symbol}: ${alert.ruleText} — MACD ${macd.toFixed(3)} vs signal ${signal.toFixed(3)}. Observation only, not an order.`, context: { ...baseContext, macd, signal, prevMacd, prevSignal } });
          }
        } else if (kind === "volume_spike" && volume != null && volumeMa != null && volumeMa > 0) {
          const multiple = num(params, "multiple", 2);
          if (volume >= multiple * volumeMa) {
            await this.trigger(alert, { triggerTs: closeTs, triggerPrice: bar.c, dedupeKey, message: `${symbol}: ${alert.ruleText} — bar volume ${Math.round(volume)} vs 20-bar avg ${Math.round(volumeMa)}. Observation only, not an order.`, context: { ...baseContext, volume, volumeMa, multiple } });
          }
        }
      }
    } catch {
      // never propagate
    }
  }

  private async onForecast(instrumentId: string, forecast: Forecast): Promise<void> {
    try {
      if (forecast.status !== "ok" || forecast.directionProbUp == null) return;
      const alerts = await this.activeAlerts(instrumentId);
      if (!alerts.length) return;
      if (!this.freshMarket(instrumentId)) return;
      const instrument = await this.engine.getInstrument(instrumentId);
      const symbol = instrument?.symbol ?? instrumentId;
      for (const alert of alerts) {
        if (alert.kind !== "forecast_prob") continue;
        const params = alert.params as AlertParams;
        const interval = str(params, "interval", "1m");
        const horizon = num(params, "horizonMinutes");
        if (forecast.interval !== interval || forecast.horizonMinutes !== horizon) continue;
        const operator = str(params, "operator", "gte");
        const threshold = num(params, "threshold");
        const p = forecast.directionProbUp;
        const hit = operator === "gte" ? p >= threshold : p <= threshold;
        if (!hit) continue;
        const dedupeKey = `${alert.id}:fc:${forecast.asOf}:${forecast.horizonMinutes}`;
        await this.trigger(alert, {
          triggerTs: forecast.asOf,
          triggerPrice: forecast.anchorPrice ?? 0,
          dedupeKey,
          message: `${symbol}: ${alert.ruleText} — ${Math.round(p * 100)}% up (${forecast.interval} ${horizon}m, model ${forecast.modelVersion}). Observation only, not an order.`,
          context: { kind: "forecast_prob", forecastId: forecast.id, directionProbUp: p, interval: forecast.interval, horizonMinutes: forecast.horizonMinutes, modelVersion: forecast.modelVersion, asOf: forecast.asOf, freshness: forecast.modelKey },
        });
      }
    } catch {
      // never propagate
    }
  }
}
