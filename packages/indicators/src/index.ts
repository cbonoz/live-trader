import { INTERVAL_MS } from "@livetrader/contracts";
import type { IndicatorConfig, IndicatorLatest, IndicatorSnapshotMessage, IndicatorSeries, TechnicalsSummary } from "@livetrader/contracts";
import { ALL_INDICATORS } from "./indicators";
import type { IndicatorComputation, IndicatorContext, IndicatorDef, IndicatorParams, IndicatorStateLabel, OhlcvBar } from "./types";

export * from "./types";
export * from "./math";
export { ALL_INDICATORS } from "./indicators";

export const INDICATORS: Record<string, IndicatorDef> = Object.fromEntries(ALL_INDICATORS.map((d) => [d.id, d]));

export function getIndicator(id: string): IndicatorDef {
  const def = INDICATORS[id];
  if (!def) throw new Error(`Unknown indicator: ${id}`);
  return def;
}

export function resolveParams(id: string, params?: IndicatorParams): IndicatorParams {
  return { ...getIndicator(id).defaults, ...(params ?? {}) };
}

export function indicatorKey(id: string, params?: IndicatorParams): string {
  const def = getIndicator(id);
  const merged = resolveParams(id, params);
  if (def.keyOf) return def.keyOf(merged);
  const keys = Object.keys(def.defaults);
  if (keys.length === 0) return id;
  const parts = keys.map((k) => {
    const v = merged[k];
    if (typeof v === "boolean") return v ? "1" : "0";
    if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(8)));
    return String(v);
  });
  return `${id}:${parts.join(":")}`;
}

export function makeIndicatorConfig(id: string, params?: IndicatorParams, extra?: Partial<IndicatorConfig>): IndicatorConfig {
  const def = getIndicator(id);
  const merged = resolveParams(id, params);
  return {
    key: indicatorKey(id, merged),
    indicatorId: id,
    params: merged,
    pane: def.pane,
    visible: true,
    ...(extra ?? {}),
  };
}

export function computeSeries(id: string, params: IndicatorParams | undefined, bars: OhlcvBar[], ctx?: IndicatorContext): IndicatorComputation {
  return getIndicator(id).compute(bars, params, ctx);
}

export const DEFAULT_INDICATOR_CONFIGS: IndicatorConfig[] = [
  makeIndicatorConfig("vwap"),
  makeIndicatorConfig("ema", { period: 9 }),
  makeIndicatorConfig("ema", { period: 21 }),
  makeIndicatorConfig("bollinger", { period: 20, mult: 2 }),
  makeIndicatorConfig("volume", { maPeriod: 20 }),
  makeIndicatorConfig("rsi", { period: 14 }),
  makeIndicatorConfig("macd", { fast: 12, slow: 26, signal: 9 }),
];

/** Full canonical set used for server snapshots, Technicals, READ, and alerts. */
export const SNAPSHOT_CONFIGS: IndicatorConfig[] = [
  makeIndicatorConfig("sma", { period: 20 }),
  makeIndicatorConfig("sma", { period: 50 }),
  makeIndicatorConfig("ema", { period: 9 }),
  makeIndicatorConfig("ema", { period: 21 }),
  makeIndicatorConfig("vwap"),
  makeIndicatorConfig("bollinger", { period: 20, mult: 2 }),
  makeIndicatorConfig("keltner", { emaPeriod: 20, atrPeriod: 10, mult: 2 }),
  makeIndicatorConfig("donchian", { period: 20 }),
  makeIndicatorConfig("ichimoku", { tenkan: 9, kijun: 26, senkouB: 52, displacement: 26, chikou: 26 }),
  makeIndicatorConfig("psar", { step: 0.02, max: 0.2 }),
  makeIndicatorConfig("supertrend", { atrPeriod: 10, mult: 3 }),
  makeIndicatorConfig("pivots"),
  makeIndicatorConfig("volume", { maPeriod: 20 }),
  makeIndicatorConfig("rsi", { period: 14 }),
  makeIndicatorConfig("macd", { fast: 12, slow: 26, signal: 9 }),
  makeIndicatorConfig("stoch", { kPeriod: 14, kSmooth: 3, dSmooth: 3 }),
  makeIndicatorConfig("atr", { period: 14 }),
  makeIndicatorConfig("adx", { period: 14 }),
  makeIndicatorConfig("obv"),
  makeIndicatorConfig("mfi", { period: 14 }),
  makeIndicatorConfig("cci", { period: 20 }),
  makeIndicatorConfig("willr", { period: 14 }),
  makeIndicatorConfig("roc", { period: 12 }),
  makeIndicatorConfig("cmf", { period: 20 }),
  makeIndicatorConfig("ao", { fast: 5, slow: 34 }),
];

export type PresetName = "intraday_active" | "trend" | "momentum" | "volatility" | "minimal" | "clean";

export const PRESET_LABELS: Record<PresetName, string> = {
  intraday_active: "Intraday Active",
  trend: "Trend",
  momentum: "Momentum",
  volatility: "Volatility",
  minimal: "Minimal",
  clean: "Clean",
};

export const PRESETS: Record<PresetName, IndicatorConfig[]> = {
  intraday_active: DEFAULT_INDICATOR_CONFIGS,
  trend: [
    makeIndicatorConfig("sma", { period: 20 }),
    makeIndicatorConfig("sma", { period: 50 }),
    makeIndicatorConfig("ema", { period: 9 }),
    makeIndicatorConfig("supertrend", { atrPeriod: 10, mult: 3 }),
    makeIndicatorConfig("adx", { period: 14 }),
  ],
  momentum: [
    makeIndicatorConfig("rsi", { period: 14 }),
    makeIndicatorConfig("macd", { fast: 12, slow: 26, signal: 9 }),
    makeIndicatorConfig("stoch", { kPeriod: 14, kSmooth: 3, dSmooth: 3 }),
    makeIndicatorConfig("ao", { fast: 5, slow: 34 }),
  ],
  volatility: [
    makeIndicatorConfig("bollinger", { period: 20, mult: 2 }),
    makeIndicatorConfig("keltner", { emaPeriod: 20, atrPeriod: 10, mult: 2 }),
    makeIndicatorConfig("atr", { period: 14 }),
  ],
  minimal: [
    makeIndicatorConfig("sma", { period: 20 }),
    makeIndicatorConfig("sma", { period: 50 }),
    makeIndicatorConfig("vwap"),
    makeIndicatorConfig("rsi", { period: 14 }),
    makeIndicatorConfig("macd", { fast: 12, slow: 26, signal: 9 }),
    makeIndicatorConfig("volume", { maPeriod: 20 }),
  ],
  clean: [makeIndicatorConfig("volume", { maPeriod: 20 })],
};

function latestState(def: IndicatorDef, params: IndicatorParams, latest: Record<string, number | null>, prev?: Record<string, number | null>): IndicatorStateLabel {
  const primary = def.outputs[0]!;
  if (latest[primary] === null || latest[primary] === undefined) return "warming_up";
  return def.state ? def.state(latest, prev) : "neutral";
}

export interface SnapshotOptions {
  includeFormingBar: boolean;
  finalized?: boolean;
  configs?: IndicatorConfig[];
  ctx?: IndicatorContext;
}

/** Compute latest values for the full canonical snapshot set merged with any active layout configs. */
export function computeSnapshot(instrumentId: string, interval: keyof typeof INTERVAL_MS, bars: OhlcvBar[], opts: SnapshotOptions): IndicatorSnapshotMessage & { latest: IndicatorLatest[] } {
  const configsByKey = new Map<string, IndicatorConfig>();
  for (const c of SNAPSHOT_CONFIGS) configsByKey.set(c.key, c);
  for (const c of opts.configs ?? DEFAULT_INDICATOR_CONFIGS) configsByKey.set(c.key, c);
  const values: Record<string, Record<string, number | null>> = {};
  const latest: IndicatorLatest[] = [];
  let asOf: number | null = null;
  for (const cfg of configsByKey.values()) {
    const def = INDICATORS[cfg.indicatorId];
    if (!def) continue;
    const comp = computeSeries(cfg.indicatorId, cfg.params, bars, opts.ctx);
    const last: Record<string, number | null> = {};
    const prev: Record<string, number | null> = {};
    for (const [outName, arr] of Object.entries(comp.values)) {
      last[outName] = arr.length ? (arr[arr.length - 1] ?? null) : null;
      prev[outName] = arr.length > 1 ? (arr[arr.length - 2] ?? null) : null;
    }
    values[cfg.key] = last;
    const primary = def.outputs[0]!;
    const required = Math.max(1, def.warmup(cfg.params));
    let warmupRemaining = 0;
    if (last[primary] === null || last[primary] === undefined) {
      warmupRemaining = Math.max(1, required - bars.length);
    }
    const state = latestState(def, cfg.params, last, prev);
    latest.push({
      key: cfg.key,
      indicatorId: cfg.indicatorId,
      name: def.name,
      pane: def.pane,
      params: cfg.params,
      values: last,
      state,
      warmupRemaining,
      asOf: bars.length ? bars[bars.length - 1]!.t + (INTERVAL_MS[interval] ?? 0) : null,
      includesFormingBar: opts.includeFormingBar,
    });
  }
  if (bars.length) asOf = bars[bars.length - 1]!.t + (INTERVAL_MS[interval] ?? 0);
  return {
    instrumentId,
    interval,
    asOf,
    includesFormingBar: opts.includeFormingBar,
    finalized: opts.finalized ?? !opts.includeFormingBar,
    values,
    latest,
  };
}

export function computeIndicatorSeriesList(configs: IndicatorConfig[], bars: OhlcvBar[], ctx?: IndicatorContext): IndicatorSeries[] {
  return configs.map((cfg) => {
    const def = getIndicator(cfg.indicatorId);
    const comp = computeSeries(cfg.indicatorId, cfg.params, bars, ctx);
    return { key: cfg.key, indicatorId: cfg.indicatorId, name: def.name, pane: cfg.pane, params: cfg.params, values: comp.values, meta: comp.meta };
  });
}

function fmtNum(n: number | null | undefined, digits = 2): string {
  return n == null || !Number.isFinite(n) ? "—" : n.toFixed(digits);
}

export interface TechnicalsInput {
  snapshot: Pick<IndicatorSnapshotMessage, "instrumentId" | "interval" | "asOf" | "includesFormingBar" | "finalized" | "values">;
  close: number;
  /** Previous-bar latest values per key, for expansion/cross checks. */
  previous?: Record<string, Record<string, number | null>>;
}

export function buildTechnicalsSummary(input: TechnicalsInput): TechnicalsSummary {
  const { values, close, previous } = { ...input, values: input.snapshot.values };
  const v = (key: string, name: string): number | null => values[key]?.[name] ?? null;
  const p = (key: string, name: string): number | null => previous?.[key]?.[name] ?? null;
  const lines: TechnicalsSummary["lines"] = [];
  const conditions: TechnicalsSummary["conditions"] = [];

  const vwap = v("vwap", "vwap");
  const ema9 = v("ema:9", "ema");
  const ema21 = v("ema:21", "ema");
  const sma20 = v("sma:20", "sma");
  const sma50 = v("sma:50", "sma");
  const adx = v("adx:14", "adx");
  const rsi = v("rsi:14", "rsi");
  const macdHist = v("macd:12:26:9", "histogram");
  const stochK = v("stoch:14:3:3", "k");
  const atrPct = v("atr:14", "atrPct");
  const bandwidth = v("bollinger:20:2", "bandwidth");
  const prevBandwidth = p("bollinger:20:2", "bandwidth");
  const vol = v("volume:20", "volume");
  const volMa = v("volume:20", "volumeMa");
  const obv = v("obv", "obv");
  const prevObv = p("obv", "obv");

  if (vwap != null) {
    const parts: string[] = [`Price is ${close >= vwap ? "above" : "below"} session VWAP`];
    if (ema9 != null) parts.push(`EMA 9 ${close >= ema9 ? "above" : "below"}`);
    if (ema21 != null) parts.push(`EMA 21 ${close >= ema21 ? "above" : "below"}`);
    if (adx != null) parts.push(`ADX ${fmtNum(adx, 1)} (${adx >= 25 ? "developing trend" : adx < 20 ? "weak trend" : "trend forming"})`);
    lines.push({ label: "Trend", text: `${parts.join("; ")}.`, ruleId: "trend_vwap_ema_adx" });
    conditions.push({ ruleId: "close_above_vwap", text: "Close above session VWAP", met: close > vwap });
    conditions.push({ ruleId: "close_below_vwap", text: "Close below session VWAP", met: close < vwap });
  } else {
    lines.push({ label: "Trend", text: "Trend: VWAP not available yet (warming up).", ruleId: "trend_warming_up" });
  }

  if (sma20 != null && sma50 != null) {
    lines.push({
      label: "Structure",
      text: `SMA 20 is ${sma20 >= sma50 ? "above" : "below"} SMA 50${ema9 != null && ema21 != null ? `; EMA 9 is ${ema9 >= ema21 ? "above" : "below"} EMA 21` : ""}.`,
      ruleId: "sma_ema_structure",
    });
  }

  if (rsi != null) {
    const rsiWord = rsi >= 70 ? "overbought" : rsi <= 30 ? "oversold" : rsi > 55 ? "leaning bullish" : rsi < 45 ? "leaning bearish" : "neutral";
    const parts = [`RSI 14 at ${fmtNum(rsi, 1)} (${rsiWord})`];
    if (macdHist != null) parts.push(`MACD histogram ${macdHist >= 0 ? "positive" : "negative"}`);
    if (stochK != null) parts.push(`Stochastic %K ${fmtNum(stochK, 1)}`);
    lines.push({ label: "Momentum", text: `${parts.join("; ")}.`, ruleId: "momentum_rsi_macd_stoch" });
    conditions.push({ ruleId: "rsi_oversold", text: "RSI(14) < 30", met: rsi < 30 });
    conditions.push({ ruleId: "rsi_overbought", text: "RSI(14) > 70", met: rsi > 70 });
  } else {
    lines.push({ label: "Momentum", text: "Momentum readings are warming up.", ruleId: "momentum_warming_up" });
  }

  if (atrPct != null) {
    const bwState = bandwidth != null && prevBandwidth != null ? (bandwidth > prevBandwidth * 1.0001 ? "expanding" : bandwidth < prevBandwidth * 0.9999 ? "contracting" : "flat") : null;
    const bwText = bandwidth != null ? `; Bollinger bandwidth ${fmtNum(bandwidth * 100, 2)}%${bwState ? ` ${bwState}` : ""}` : "";
    lines.push({ label: "Volatility", text: `ATR is ${fmtNum(atrPct, 2)}% of price${bwText}.`, ruleId: "volatility_atr_bollinger" });
  } else {
    lines.push({ label: "Volatility", text: "Volatility readings are warming up.", ruleId: "volatility_warming_up" });
  }

  if (vol != null) {
    const rel = volMa != null && volMa > 0 ? vol / volMa : null;
    const obvTrend = obv != null && prevObv != null ? (obv > prevObv ? "rising" : obv < prevObv ? "falling" : "flat") : null;
    const parts = [rel != null ? `Volume is ${fmtNum(rel, 2)}× its 20-bar average` : "Volume average is warming up"];
    if (obvTrend) parts.push(`OBV is ${obvTrend}`);
    lines.push({ label: "Volume", text: `${parts.join("; ")}.`, ruleId: "volume_obv" });
    if (rel != null) conditions.push({ ruleId: "volume_spike", text: "Volume ≥ 2× 20-bar average", met: rel >= 2 });
  }

  conditions.push({ ruleId: "adx_trend", text: "ADX(14) ≥ 25", met: adx != null && adx >= 25 });
  conditions.push({ ruleId: "macd_hist_positive", text: "MACD histogram positive", met: macdHist != null && macdHist > 0 });
  conditions.push({ ruleId: "macd_hist_negative", text: "MACD histogram negative", met: macdHist != null && macdHist < 0 });

  return {
    instrumentId: input.snapshot.instrumentId,
    interval: input.snapshot.interval,
    asOf: input.snapshot.asOf,
    includesFormingBar: input.snapshot.includesFormingBar,
    finalized: input.snapshot.finalized,
    lines,
    conditions,
  };
}
