import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity, BarChart3, Compass, Gauge, LineChart } from "lucide-react";
import type { Bar, Forecast, ForecastBundle, IndicatorSnapshotMessage, Instrument, Quote, TechnicalsSummary } from "@livetrader/contracts";
import { computeSeries, getIndicator } from "@livetrader/indicators";
import { apiGet, errorMessage } from "../lib/api";
import { cn, fmtNum, fmtPct, fmtPrice, fmtSignedPrice, fmtVolume, priceDigits, tzForInstrument } from "../lib/format";
import { useMarket, useNow } from "../lib/hooks";
import { useWorkspace } from "../state/workspace";
import { useInstrument } from "./TopBar";
import { useForecastBundle } from "./ForecastTab";
import { Badge, EmptyState, Spinner } from "./ui";

type Stance = "up" | "down" | "neutral";
interface Observation {
  group: "Trend" | "Momentum" | "Volatility" | "Participation";
  label: string;
  reading: string;
  stance: Stance;
}
interface LevelRow {
  group: string;
  label: string;
  price: number;
  kind: "overlay" | "pivot" | "profile" | "session" | "range";
}

export interface AnalysisPanelProps {
  instrumentId: string;
  interval: string;
  instrument?: Instrument;
  bars: Bar[];
  quote?: Pick<Quote, "last" | "open" | "high" | "low" | "prevClose" | "volume"> | null;
  snapshot: IndicatorSnapshotMessage | null;
  technicals?: TechnicalsSummary | null;
  forecasts: Forecast[];
  forecastEnabled: boolean;
  isReplay?: boolean;
  replayAsOf?: number | null;
  stale?: boolean;
}

function toneForStance(s: Stance): "up" | "down" | "muted" {
  return s === "up" ? "up" : s === "down" ? "down" : "muted";
}

function buildObservations(snapshot: IndicatorSnapshotMessage | null, bars: Bar[]): Observation[] {
  if (!snapshot) return [];
  const v = (key: string, out: string): number | null => snapshot.values[key]?.[out] ?? null;
  const last = snapshot.latest?.find((l) => l.key === "obv")?.state;
  const out: Observation[] = [];
  const push = (group: Observation["group"], label: string, reading: string, stance: Stance) => out.push({ group, label, reading, stance });
  const closes = bars.map((b) => b.c);
  const lastClose = closes[closes.length - 1] ?? null;

  const vwap = v("vwap", "vwap");
  if (lastClose != null && vwap != null) push("Trend", "Close vs session VWAP", `${lastClose >= vwap ? "above" : "below"} ${fmtNum(vwap, 2)}`, lastClose >= vwap ? "up" : "down");
  const ema9 = v("ema:9", "ema");
  const ema21 = v("ema:21", "ema");
  if (lastClose != null && ema9 != null) push("Trend", "Close vs EMA 9", `${lastClose >= ema9 ? "above" : "below"} ${fmtNum(ema9, 2)}`, lastClose >= ema9 ? "up" : "down");
  if (ema9 != null && ema21 != null) push("Trend", "EMA 9 vs EMA 21", ema9 >= ema21 ? "EMA 9 above EMA 21" : "EMA 9 below EMA 21", ema9 >= ema21 ? "up" : "down");
  const sma20 = v("sma:20", "sma");
  const sma50 = v("sma:50", "sma");
  if (sma20 != null && sma50 != null) push("Trend", "SMA 20 vs SMA 50", sma20 >= sma50 ? "SMA 20 above SMA 50" : "SMA 20 below SMA 50", sma20 >= sma50 ? "up" : "down");
  const stDir = v("supertrend", "direction");
  if (stDir != null) push("Trend", "SuperTrend direction", stDir > 0 ? "up (price above trailing stop)" : "down (price below trailing stop)", stDir > 0 ? "up" : "down");
  const adx = v("adx:14", "adx");
  const plusDi = v("adx:14", "plusDi");
  const minusDi = v("adx:14", "minusDi");
  if (adx != null) {
    const directional = adx >= 25 && plusDi != null && minusDi != null ? (plusDi >= minusDi ? "up" : "down") : "neutral";
    push("Trend", "ADX(14) trend strength", `${fmtNum(adx, 1)} (${adx >= 25 ? "developing/strong trend" : adx < 20 ? "weak/range" : "forming"})${plusDi != null && minusDi != null ? ` · +DI ${fmtNum(plusDi, 1)} / −DI ${fmtNum(minusDi, 1)}` : ""}`, directional as Stance);
  }

  const rsi = v("rsi:14", "rsi");
  if (rsi != null) {
    const word = rsi >= 70 ? "overbought" : rsi <= 30 ? "oversold" : rsi > 55 ? "leaning bullish" : rsi < 45 ? "leaning bearish" : "neutral";
    push("Momentum", "RSI(14)", `${fmtNum(rsi, 1)} (${word})`, rsi > 70 || rsi < 30 ? "neutral" : rsi > 55 ? "up" : rsi < 45 ? "down" : "neutral");
  }
  const macdHist = v("macd:12:26:9", "histogram");
  if (macdHist != null) push("Momentum", "MACD histogram", `${macdHist >= 0 ? "positive" : "negative"} (${fmtNum(macdHist, 3)})`, macdHist > 0 ? "up" : macdHist < 0 ? "down" : "neutral");
  const k = v("stoch:14:3:3", "k");
  const d = v("stoch:14:3:3", "d");
  if (k != null && d != null) push("Momentum", "Stochastic %K vs %D", `%K ${fmtNum(k, 1)} vs %D ${fmtNum(d, 1)} · ${k >= 80 ? "overbought" : k <= 20 ? "oversold" : k >= d ? "K above D" : "K below D"}`, k > 80 || k < 20 ? "neutral" : k >= d ? "up" : "down");
  const roc = v("roc:12", "roc");
  if (roc != null) push("Momentum", "Rate of change (12)", `${fmtPct(roc, 2)} over 12 bars`, roc > 0 ? "up" : roc < 0 ? "down" : "neutral");
  const ao = v("ao:5:34", "ao");
  if (ao != null) push("Momentum", "Awesome Oscillator", `${ao >= 0 ? "positive" : "negative"} (${fmtNum(ao, 3)})`, ao > 0 ? "up" : ao < 0 ? "down" : "neutral");

  const atrPct = v("atr:14", "atrPct");
  const atr = v("atr:14", "atr");
  if (atrPct != null && atr != null) push("Volatility", "ATR(14) as % of price", `${fmtPct(atrPct, 2, false)} ($${fmtNum(atr, 2)})`, "neutral");
  const bandwidth = v("bollinger:20:2", "bandwidth");
  const percentB = v("bollinger:20:2", "percentB");
  if (bandwidth != null) push("Volatility", "Bollinger bandwidth", `${fmtPct(bandwidth * 100, 2, false)}${percentB != null ? ` · %B ${fmtNum(percentB, 2)}` : ""}${percentB != null && percentB > 1 ? " (above upper band)" : percentB != null && percentB < 0 ? " (below lower band)" : ""}`, "neutral");
  push("Volatility", "Price position in day range", dayRangePositionText(quoteForRange(bars)), "neutral");

  const vol = v("volume:20", "volume");
  const volMa = v("volume:20", "volumeMa");
  if (vol != null && volMa != null && volMa > 0) {
    const rel = vol / volMa;
    push("Participation", "Volume vs 20-bar average", `${rel.toFixed(2)}× (${fmtVolume(vol)} vs ${fmtVolume(volMa)})`, rel >= 1.5 ? "neutral" : "neutral");
  }
  if (last === "bullish" || last === "bearish" || last === "neutral") push("Participation", "On-balance volume (last bar)", `OBV ${last} on latest bar`, last === "bullish" ? "up" : last === "bearish" ? "down" : "neutral");
  const mfi = v("mfi:14", "mfi");
  if (mfi != null) push("Participation", "Money Flow Index (14)", `${fmtNum(mfi, 1)} (${mfi >= 80 ? "overbought" : mfi <= 20 ? "oversold" : "neutral"})`, mfi > 80 || mfi < 20 ? "neutral" : mfi > 50 ? "up" : "down");
  const cmf = v("cmf:20", "cmf");
  if (cmf != null) push("Participation", "Chaikin Money Flow (20)", `${cmf >= 0 ? "positive" : "negative"} (${fmtNum(cmf, 3)})`, cmf > 0 ? "up" : cmf < 0 ? "down" : "neutral");
  return out;
}

function quoteForRange(bars: Bar[]): { high: number; low: number; last: number } | null {
  if (!bars.length) return null;
  const high = Math.max(...bars.map((b) => b.h));
  const low = Math.min(...bars.map((b) => b.l));
  return { high, low, last: bars[bars.length - 1]!.c };
}

function dayRangePositionText(q: { high: number; low: number; last: number } | null): string {
  if (!q || q.high <= q.low) return "flat / unavailable";
  const pct = ((q.last - q.low) / (q.high - q.low)) * 100;
  return `${pct.toFixed(0)}% of session range (low ${fmtNum(q.low, 2)} · high ${fmtNum(q.high, 2)})`;
}

function realizedVolPct(bars: Bar[]): number | null {
  const n = Math.min(21, bars.length);
  if (n < 6) return null;
  const closes = bars.slice(-n).map((b) => b.c);
  const rets: number[] = [];
  for (let i = 1; i < closes.length; i++) rets.push(Math.log(closes[i]! / closes[i - 1]!));
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, rets.length - 1);
  // Session-scaled: 390 one-minute bars per regular session.
  return Math.sqrt(variance) * Math.sqrt(390) * 100;
}

export function AnalysisPanel({ instrumentId, interval, instrument, bars, quote, snapshot, technicals, forecasts, forecastEnabled, isReplay = false, replayAsOf = null, stale = false }: AnalysisPanelProps) {
  const tick = instrument?.tickSize ?? 0.01;
  const tz = tzForInstrument(instrument);
  const observations = useMemo(() => buildObservations(snapshot, bars), [snapshot, bars]);
  const counts = useMemo(
    () => ({
      up: observations.filter((o) => o.stance === "up").length,
      down: observations.filter((o) => o.stance === "down").length,
      neutral: observations.filter((o) => o.stance === "neutral").length,
    }),
    [observations],
  );
  const totalDirectional = counts.up + counts.down;
  const lastPrice = quote?.last ?? bars[bars.length - 1]?.c ?? null;

  const levels: LevelRow[] = useMemo(() => {
    if (!snapshot || lastPrice == null) return [];
    const rows: LevelRow[] = [];
    const v = (key: string, out: string) => snapshot.values[key]?.[out] ?? null;
    const add = (group: LevelRow["group"], label: string, price: number | null, kind: LevelRow["kind"]) => {
      if (price != null && Number.isFinite(price) && price > 0) rows.push({ group, label, price, kind });
    };
    if (quote) {
      add("Session", "Day high", quote.high, "session");
      add("Session", "Day low", quote.low, "session");
      add("Session", "Day open", quote.open, "session");
      add("Session", "Prior close", quote.prevClose, "session");
    } else if (bars.length) {
      add("Session", "Session high (to cursor)", Math.max(...bars.map((b) => b.h)), "session");
      add("Session", "Session low (to cursor)", Math.min(...bars.map((b) => b.l)), "session");
    }
    add("Overlays", "Session VWAP", v("vwap", "vwap"), "overlay");
    add("Overlays", "Bollinger upper (20,2)", v("bollinger:20:2", "upper"), "overlay");
    add("Overlays", "Bollinger middle (20,2)", v("bollinger:20:2", "middle"), "overlay");
    add("Overlays", "Bollinger lower (20,2)", v("bollinger:20:2", "lower"), "overlay");
    add("Overlays", "Donchian upper (20)", v("donchian:20", "upper"), "overlay");
    add("Overlays", "Donchian lower (20)", v("donchian:20", "lower"), "overlay");
    add("Pivot levels (prior session)", "Pivot P", v("pivots", "p"), "pivot");
    add("Pivot levels (prior session)", "Resistance R1", v("pivots", "r1"), "pivot");
    add("Pivot levels (prior session)", "Resistance R2", v("pivots", "r2"), "pivot");
    add("Pivot levels (prior session)", "Resistance R3", v("pivots", "r3"), "pivot");
    add("Pivot levels (prior session)", "Support S1", v("pivots", "s1"), "pivot");
    add("Pivot levels (prior session)", "Support S2", v("pivots", "s2"), "pivot");
    add("Pivot levels (prior session)", "Support S3", v("pivots", "s3"), "pivot");
    // Volume profile levels computed from causal session bars (session-anchored in instrument timezone).
    try {
      const vpBars = bars.map((b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }));
      if (vpBars.length) {
        const comp = computeSeries("volprofile", { rows: 24, valueAreaPct: 0.7 }, vpBars, { timezone: tz });
        const lastIdx = vpBars.length - 1;
        add("Volume profile (session)", "POC", comp.values.poc?.[lastIdx] ?? null, "profile");
        add("Volume profile (session)", "Value area high (VAH)", comp.values.vah?.[lastIdx] ?? null, "profile");
        add("Volume profile (session)", "Value area low (VAL)", comp.values.val?.[lastIdx] ?? null, "profile");
      }
    } catch {
      // volume profile unavailable for degenerate inputs
    }
    return rows;
  }, [snapshot, bars, quote, lastPrice, tz]);

  const atrVal = snapshot?.values["atr:14"]?.atr ?? null;
  const atrPct = snapshot?.values["atr:14"]?.atrPct ?? null;
  const bandwidth = snapshot?.values["bollinger:20:2"]?.bandwidth ?? null;
  const percentB = snapshot?.values["bollinger:20:2"]?.percentB ?? null;
  const sessionRangePct = quote && quote.prevClose > 0 ? ((quote.high - quote.low) / quote.prevClose) * 100 : null;
  const gapPct = quote && quote.prevClose > 0 ? ((quote.open - quote.prevClose) / quote.prevClose) * 100 : null;
  const realized = realizedVolPct(bars);
  const recent = bars.slice(-20);
  const hi20 = recent.length ? Math.max(...recent.map((b) => b.h)) : null;
  const lo20 = recent.length ? Math.min(...recent.map((b) => b.l)) : null;

  const forecastRows = useMemo(() => [...forecasts].sort((a, b) => a.horizonMinutes - b.horizonMinutes), [forecasts]);
  const groups: Array<Observation["group"]> = ["Trend", "Momentum", "Volatility", "Participation"];

  if (!snapshot && !bars.length) {
    return (
      <div className="p-4">
        <EmptyState title="Analysis is warming up">Waiting for bars and the indicator snapshot…</EmptyState>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 p-4" data-testid="analysis-tab">
      <div>
        <div className="flex items-center gap-2">
          <Compass size={16} className="text-info" />
          <h2 className="text-sm font-semibold text-text">Analysis</h2>
          <Badge tone="muted">{interval}{isReplay ? " · replay" : ""}</Badge>
          {stale && <Badge tone="warning">STALE</Badge>}
        </div>
        <p className="mt-0.5 text-[11px] text-muted">
          Deterministic evidence read from indicators, key levels, volatility, and the forecast set. Descriptive observations — not recommendations, not investment advice.
          {isReplay && replayAsOf ? ` Computed only from bars closing at/before the replay cursor (${new Date(replayAsOf).toISOString().slice(11, 16)} UTC).` : ""}
        </p>
      </div>

      {/* Evidence tally */}
      <section className="rounded-md border border-border bg-raised/35 p-3" aria-label="Evidence tally" data-testid="analysis-tally">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
            <Gauge size={13} /> Evidence tally
          </h3>
          <span className="mono text-[10px] text-muted">{observations.length} observations</span>
        </div>
        <div className="mt-2 flex h-2 w-full overflow-hidden rounded-full bg-bg" role="img" aria-label={`${counts.up} upward-leaning, ${counts.down} downward-leaning, ${counts.neutral} neutral observations`}>
          {counts.up > 0 && <div className="h-full bg-up/80" style={{ width: `${(counts.up / Math.max(1, observations.length)) * 100}%` }} />}
          {counts.neutral > 0 && <div className="h-full bg-muted/40" style={{ width: `${(counts.neutral / Math.max(1, observations.length)) * 100}%` }} />}
          {counts.down > 0 && <div className="h-full bg-down/80" style={{ width: `${(counts.down / Math.max(1, observations.length)) * 100}%` }} />}
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
          <span className="text-up">▲ {counts.up} leaning upward</span>
          <span className="text-muted">● {counts.neutral} neutral / two-sided / context</span>
          <span className="text-down">▼ {counts.down} leaning downward</span>
          <span className="ml-auto font-mono text-[10px] text-muted">
            {totalDirectional > 0 ? `${Math.round((counts.up / totalDirectional) * 100)}% of directional readings lean up` : "no directional readings yet"}
          </span>
        </div>
        <p className="mt-1.5 text-[10px] leading-relaxed text-muted">
          A count of simple, separately-computed observations across trend, momentum, volatility, and participation. Many are correlated, so this is a scan aid — not a score, signal, or probability. The probabilistic forecast lives in the Forecast tab.
        </p>
      </section>

      {/* Observations by group */}
      <section aria-label="Observations" className="flex flex-col gap-2">
        {groups.map((group) => {
          const rows = observations.filter((o) => o.group === group);
          if (!rows.length) return null;
          return (
            <div key={group} className="overflow-hidden rounded border border-border">
              <div className="bg-raised/60 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted">{group}</div>
              <div className="divide-y divide-border/60">
                {rows.map((o) => (
                  <div key={o.label} className="flex items-center gap-2 px-2.5 py-1.5 text-[11px]">
                    <span className="w-40 shrink-0 text-muted">{o.label}</span>
                    <span className="min-w-0 flex-1 truncate text-text/90" title={o.reading}>
                      {o.reading}
                    </span>
                    <Badge tone={toneForStance(o.stance)} className="w-14 justify-center px-1 py-0 text-[9px]">
                      {o.stance === "up" ? "▲ up" : o.stance === "down" ? "▼ down" : "● n/a"}
                    </Badge>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </section>

      {/* Forecast comparison */}
      <section className="rounded-md border border-border bg-raised/30 p-3" aria-label="Forecast horizon comparison" data-testid="analysis-forecasts">
        <h3 className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
          <LineChart size={13} /> Forecast horizon comparison
        </h3>
        {!forecastEnabled ? (
          <p className="text-[11px] text-muted">Forecasts are available on 1m and 5m charts. Switch timeframe to compare horizons.</p>
        ) : forecastRows.length === 0 ? (
          <p className="text-[11px] text-muted">{isReplay ? "No historical forecast available for this bar." : "No forecast set loaded for this anchor yet."}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-[11px]">
              <thead className="text-[10px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="py-1 pr-2">Horizon</th>
                  <th className="py-1 pr-2">P(up)</th>
                  <th className="py-1 pr-2">Bias</th>
                  <th className="py-1 pr-2 text-right">Median</th>
                  <th className="py-1 pr-2 text-right">80% range</th>
                  <th className="py-1 pr-2 text-right">Range width</th>
                  <th className="py-1 pr-2 text-right">× ATR</th>
                  <th className="py-1 text-right">n</th>
                </tr>
              </thead>
              <tbody>
                {forecastRows.map((f) => {
                  if (f.status !== "ok" || f.directionProbUp == null || f.quantiles == null || f.anchorPrice == null) {
                    return (
                      <tr key={f.horizonMinutes} className="border-t border-border/60 text-muted">
                        <td className="mono py-1.5 pr-2">{f.horizonMinutes}m</td>
                        <td colSpan={7} className="py-1.5 text-[10px]">
                          {f.status} ({f.reason ?? "no estimate"})
                        </td>
                      </tr>
                    );
                  }
                  const q = f.quantiles;
                  const pct = Math.round(f.directionProbUp * 100);
                  const widthPct = (q.p90 - q.p10) * 100;
                  const widthPrice = f.anchorPrice * (q.p90 - q.p10);
                  const atrMult = atrVal != null && atrVal > 0 ? widthPrice / atrVal : null;
                  return (
                    <tr key={f.horizonMinutes} className="border-t border-border/60">
                      <td className="mono py-1.5 pr-2 text-text">{f.horizonMinutes}m</td>
                      <td className="mono py-1.5 pr-2 text-text">{pct}%</td>
                      <td className="py-1.5 pr-2 text-[10px] text-text/90">{f.directionProbUp >= 0.55 ? "upward" : f.directionProbUp <= 0.45 ? "downward" : "near coin flip"}</td>
                      <td className="mono py-1.5 pr-2 text-right text-text">{fmtPct(q.p50 * 100)}</td>
                      <td className="mono py-1.5 pr-2 text-right text-text/90">
                        {fmtPct(q.p10 * 100)} … {fmtPct(q.p90 * 100)}
                      </td>
                      <td className="mono py-1.5 pr-2 text-right text-muted">
                        {widthPct.toFixed(2)}% · {fmtSignedPrice(widthPrice, tick).replace(/^[+-]/, "")}
                      </td>
                      <td className="mono py-1.5 pr-2 text-right text-muted">{atrMult != null ? `${atrMult.toFixed(2)}×` : "—"}</td>
                      <td className="mono py-1.5 text-right text-muted">{f.sampleSize ?? "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {forecastRows.some((f) => f.status === "ok") && atrVal != null && (
          <p className="mt-1.5 text-[10px] leading-relaxed text-muted">
            Horizon rows are separate models of trailing return distributions for each horizon; they are not a compounded path. “× ATR” compares the 80% range width to the current ATR(14) in price units.
          </p>
        )}
      </section>

      {/* Key levels */}
      <section className="rounded-md border border-border bg-raised/30 p-3" aria-label="Key levels" data-testid="analysis-levels">
        <h3 className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
          <BarChart3 size={13} /> Key levels &amp; distance from last
        </h3>
        {levels.length === 0 || lastPrice == null ? (
          <p className="text-[11px] text-muted">Levels need a current price and indicator snapshot.</p>
        ) : (
          <div className="max-h-72 overflow-y-auto">
            <table className="w-full text-left text-[11px]">
              <thead className="sticky top-0 bg-[#141c26] text-[10px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="py-1 pr-2">Level</th>
                  <th className="py-1 pr-2">Group</th>
                  <th className="py-1 pr-2 text-right">Price</th>
                  <th className="py-1 pr-2 text-right">Distance</th>
                  <th className="py-1 text-right">Side</th>
                </tr>
              </thead>
              <tbody>
                {levels.map((l) => {
                  const dist = ((l.price - lastPrice) / lastPrice) * 100;
                  const above = l.price > lastPrice;
                  const near = Math.abs(dist) <= 0.15;
                  return (
                    <tr key={`${l.group}-${l.label}`} className={cn("border-t border-border/60", near && "bg-accent/5")} title={near ? "Within 0.15% of last price" : undefined}>
                      <td className="py-1 pr-2 text-text">{l.label}</td>
                      <td className="truncate py-1 pr-2 text-[10px] text-muted">{l.group}</td>
                      <td className="mono py-1 pr-2 text-right text-text">{fmtPrice(l.price, tick)}</td>
                      <td className={cn("mono py-1 pr-2 text-right", above ? "text-up" : "text-down")}>
                        {dist >= 0 ? "+" : ""}
                        {dist.toFixed(2)}%
                      </td>
                      <td className={cn("py-1 text-right text-[10px]", above ? "text-up" : "text-down")}>{above ? "above" : "below"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-1.5 text-[10px] leading-relaxed text-muted">
          Distance is measured from the last price ({lastPrice != null ? fmtPrice(lastPrice, tick) : "—"}). Levels near the last price are highlighted (≤ 0.15%). Volume Profile / Pivot levels are session-anchored and reset at the next session boundary.{isReplay ? " In replay, levels use only bars visible at the cursor." : ""}
        </p>
      </section>

      {/* Volatility & range */}
      <section className="rounded-md border border-border bg-raised/30 p-3" aria-label="Volatility and range" data-testid="analysis-volatility">
        <h3 className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">
          <Activity size={13} /> Volatility &amp; range
        </h3>
        <dl className="grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-3">
          <Stat label="ATR(14)" value={atrVal != null ? `$${fmtNum(atrVal, priceDigits(tick))} · ${atrPct != null ? fmtPct(atrPct, 2, false) : "—"}` : "—"} />
          <Stat label="Bollinger bandwidth" value={bandwidth != null ? fmtPct(bandwidth * 100, 2, false) : "—"} sub={percentB != null ? `%B ${fmtNum(percentB, 2)}` : undefined} />
          <Stat label="Session range" value={sessionRangePct != null ? fmtPct(sessionRangePct, 2, false) : "—"} sub="Day high − low vs prior close" />
          <Stat label="Gap vs prior close" value={gapPct != null ? fmtPct(gapPct, 2) : "—"} sub={isReplay ? "not available in replay" : "Day open vs prior close"} />
          <Stat label="Realized vol (20 bars)" value={realized != null ? fmtPct(realized, 1, false) : "—"} sub="Session-scaled from 1m log returns" />
          <Stat
            label="20-bar range"
            value={hi20 != null && lo20 != null ? `${fmtPrice(lo20, tick)} – ${fmtPrice(hi20, tick)}` : "—"}
            sub={lastPrice != null && hi20 != null && lo20 != null && hi20 > lo20 ? `${(((lastPrice - lo20) / (hi20 - lo20)) * 100).toFixed(0)}% up the 20-bar range` : undefined}
          />
        </dl>
        <p className="mt-2 text-[10px] leading-relaxed text-muted">
          Context metrics only — high volatility widens the forecast bands; it does not imply direction. {technicals?.finalized === false ? "Includes forming-bar readings." : "Based on closed bars."}
        </p>
      </section>

      <div className="flex items-start gap-1.5 rounded border border-border bg-bg/50 px-2.5 py-2 text-[10px] text-muted">
        <Compass size={12} className="mt-0.5 shrink-0" />
        <span>
          Analysis-only workspace: no order placement, no broker connection, and no trading simulation exist in this app. Observations and forecasts are for personal research/education and can be wrong. Not investment advice.
        </span>
      </div>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded border border-border bg-bg/50 px-2.5 py-2">
      <dt className="text-[10px] text-muted">{label}</dt>
      <dd className="mono mt-0.5 text-xs font-semibold text-text">{value}</dd>
      {sub && <div className="mt-0.5 text-[10px] text-muted">{sub}</div>}
    </div>
  );
}

/** Live analysis tab wrapper (reads the same cached bars, indicator snapshot, and forecast bundle as the chart/rail). */
export function AnalysisTab() {
  const focused = useWorkspace((s) => s.focusedInstrumentId);
  const interval = useWorkspace((s) => s.interval);
  const instrumentQ = useInstrument(focused);
  const liveQuote = useMarket((s) => s.quotes[focused]);
  const liveSession = useMarket((s) => s.sessions[focused]);
  const now = useNow(1000);
  const forecastEnabled = interval === "1m" || interval === "5m";
  const bundleQ = useForecastBundle(focused, forecastEnabled ? (interval as "1m" | "5m") : "1m", forecastEnabled);
  const barsQ = useQuery<Bar[]>({
    queryKey: ["bars", focused, interval, "live"],
    queryFn: () => apiGet<Bar[]>(`/api/v1/bars/${encodeURIComponent(focused)}?interval=${interval}&limit=1000`),
    staleTime: Infinity,
    refetchInterval: 5000,
  });
  const indQ = useQuery<{ snapshot: IndicatorSnapshotMessage & { latest?: any[] }; technicals: TechnicalsSummary }>({
    queryKey: ["indicators", focused, interval, false],
    queryFn: () => apiGet(`/api/v1/indicators/${encodeURIComponent(focused)}?interval=${interval}&includeForming=false`),
    refetchInterval: 10_000,
    staleTime: 2000,
  });
  const instrument: Instrument | undefined = instrumentQ.data?.instrument;
  const session = liveSession ?? instrumentQ.data?.session;
  const stale = Boolean(session?.stale);
  const forecasts = forecastEnabled && bundleQ.data ? bundleQ.data.forecasts : [];
  const updatedAt = Math.max(barsQ.dataUpdatedAt, indQ.dataUpdatedAt);
  void now;

  if (barsQ.isLoading && !barsQ.data) {
    return (
      <div className="flex items-center gap-2 p-4 text-xs text-muted">
        <Spinner /> Loading analysis…
      </div>
    );
  }
  if ((barsQ.isError || indQ.isError) && !indQ.data) {
    return (
      <div className="p-4">
        <EmptyState title="Analysis unavailable">
          <div className="mt-1">{errorMessage(barsQ.error ?? indQ.error)}</div>
        </EmptyState>
      </div>
    );
  }
  return (
    <div data-updated-at={updatedAt || undefined}>
      <AnalysisPanel
        instrumentId={focused}
        interval={interval}
        instrument={instrument}
        bars={barsQ.data ?? []}
        quote={liveQuote ? { last: liveQuote.last, open: liveQuote.open, high: liveQuote.high, low: liveQuote.low, prevClose: liveQuote.prevClose, volume: liveQuote.volume } : null}
        snapshot={indQ.data?.snapshot ?? null}
        technicals={indQ.data?.technicals ?? null}
        forecasts={forecasts}
        forecastEnabled={forecastEnabled}
        stale={stale}
      />
    </div>
  );
}
