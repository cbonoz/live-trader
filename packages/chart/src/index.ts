import {
  ColorType,
  CrosshairMode,
  LineStyle,
  LineSeries,
  CandlestickSeries,
  HistogramSeries,
  PriceScaleMode,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
  type MouseEventParams,
  type Logical,
} from "lightweight-charts";
import type { Bar, Forecast, IndicatorConfig, RecapEvent, Session, Instrument } from "@livetrader/contracts";
import { INTERVAL_MS } from "@livetrader/contracts";
import { computeSeries, getIndicator } from "@livetrader/indicators";

export interface ChartCrosshairInfo {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export interface ChartEventMarker {
  ts: number; // event close time in ms
  barTimeMs: number;
  kind: string;
  directionHint?: "up" | "down" | "long" | "short";
  ruleId: string;
}

export interface ChartAdapterOptions {
  container: HTMLElement;
  timezone: string;
  tickSize: number;
  currency?: string;
  interval: keyof typeof INTERVAL_MS;
  configs: IndicatorConfig[];
  showVolume: boolean;
  logScale: boolean;
  chartType: "candles" | "line";
  showCone: boolean;
  colorBlind?: boolean;
  onCrosshair?: (info: ChartCrosshairInfo | null) => void;
  onVisibleRangeChange?: (range: { from: number; to: number } | null) => void;
  onScrolledBackChange?: (back: boolean) => void;
}

export const FORECAST_COLOR = "#8B7CFF";

const OVERLAY_COLORS = ["#4C8DFF", "#4CC3FF", "#F5A524", "#B48CFF", "#1FCB8A", "#FF8A65", "#9CCC65"];
const OUTPUT_COLORS: Record<string, string> = {
  middle: "#4C8DFF",
  upper: "#4C8DFF88",
  lower: "#4C8DFF88",
  vwap: "#F5A524",
  upper1: "#F5A52477",
  lower1: "#F5A52477",
  upper2: "#F5A52455",
  lower2: "#F5A52455",
  tenkan: "#4C8DFF",
  kijun: "#F0525B",
  senkouA: "#1FCB8AAA",
  senkouB: "#F0525BAA",
  chikou: "#8FA0B3AA",
  psar: "#4CC3FF",
  supertrend: "#F5A524",
  poc: "#F5A524",
  vah: "#4CC3FF",
  val: "#4CC3FF",
  p: "#E6EDF3",
  r1: "#F0525B", r2: "#F0525B", r3: "#F0525B",
  s1: "#1FCB8A", s2: "#1FCB8A", s3: "#1FCB8A",
  macd: "#4C8DFF",
  signal: "#F5A524",
  histogram: "#1FCB8A",
  k: "#4C8DFF",
  d: "#F5A524",
  atr: "#B48CFF",
  adx: "#4C8DFF",
  plusDi: "#1FCB8A",
  minusDi: "#F0525B",
  volumeMa: "#F5A524",
  ao: "#4CC3FF",
};

const SERIES_LIMIT = 10_000;

export class ChartAdapter {
  private opts: ChartAdapterOptions;
  private chart: IChartApi;
  private mainSeries!: ISeriesApi<"Candlestick"> | ISeriesApi<"Line">;
  private volumeSeries: ISeriesApi<"Histogram"> | null = null;
  private coneGuide: ISeriesApi<"Line"> | null = null;
  private indicatorSeries: Array<ISeriesApi<"Line"> | ISeriesApi<"Histogram">> = [];
  private markersApi: ISeriesMarkersPluginApi<Time> | null = null;
  private bars: Bar[] = [];
  private warmupBars: Bar[] = [];
  private barBySec = new Map<number, Bar>();
  private forecast: Forecast | null = null;
  private markers: ChartEventMarker[] = [];
  private destroyed = false;
  private resizeObserver: ResizeObserver | null = null;
  private crosshairHandler: ((param: MouseEventParams<Time>) => void) | null = null;
  private rangeHandler: ((range: { from: number; to: number } | null) => void) | null = null;
  private lastViewFrom: number | null = null;

  constructor(opts: ChartAdapterOptions) {
    this.opts = { ...opts };
    this.chart = this.createFreshChart();
    this.buildSeries();
    this.attachChartEvents();
  }

  private get upColor() { return this.opts.colorBlind ? "#4CC3FF" : "#1FCB8A"; }
  private get downColor() { return this.opts.colorBlind ? "#FF9F43" : "#F0525B"; }

  private createFreshChart(): IChartApi {
    const tz = this.opts.timezone;
    const chart = createChart(this.opts.container, {
      layout: {
        background: { type: ColorType.Solid, color: "#0B0F14" },
        textColor: "#8FA0B3",
        fontSize: 11,
        fontFamily: "Inter, system-ui, -apple-system, 'Segoe UI', sans-serif",
        attributionLogo: true,
        panes: { separatorColor: "#223041", separatorHoverColor: "#2E4057", enableResize: true },
      },
      grid: {
        vertLines: { color: "rgba(34,48,65,0.35)" },
        horzLines: { color: "rgba(34,48,65,0.35)" },
      },
      rightPriceScale: { borderColor: "#223041", scaleMargins: { top: 0.08, bottom: 0.08 }, entireTextOnly: true },
      leftPriceScale: { visible: false },
      timeScale: {
        borderColor: "#223041",
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 10,
        barSpacing: 7,
        minBarSpacing: 0.5,
        tickMarkFormatter: (time: Time) => {
          const ms = (typeof time === "number" ? time * 1000 : Number(time)) as number;
          return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms));
        },
      },
      localization: {
        timeFormatter: (time: Time) => {
          const ms = (typeof time === "number" ? time * 1000 : Number(time)) as number;
          return new Intl.DateTimeFormat("en-GB", { timeZone: tz, month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(ms));
        },
        priceFormatter: (price: number) => formatPrice(price, this.opts.tickSize),
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "#3A4B5F", width: 1, style: LineStyle.Dashed, labelBackgroundColor: "#17212C" },
        horzLine: { color: "#3A4B5F", width: 1, style: LineStyle.Dashed, labelBackgroundColor: "#17212C" },
      },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
      autoSize: true,
    });
    if (this.opts.logScale) {
      chart.priceScale("right").applyOptions({ mode: PriceScaleMode.Logarithmic });
    }
    return chart;
  }

  private precision(): number {
    const t = this.opts.tickSize;
    if (t >= 1) return 2;
    if (t >= 0.01) return 2;
    if (t >= 0.001) return 3;
    return 4;
  }

  private mainPriceFormat() {
    return { type: "price" as const, precision: this.precision(), minMove: this.opts.tickSize };
  }

  private buildSeries(): void {
    this.indicatorSeries = [];
    this.volumeSeries = null;
    this.coneGuide = null;
    this.markersApi = null;

    if (this.opts.chartType === "line") {
      const s = this.chart.addSeries(LineSeries, {
        color: "#4C8DFF",
        lineWidth: 2,
        priceFormat: this.mainPriceFormat(),
        priceLineVisible: true,
        lastValueVisible: true,
        crosshairMarkerVisible: false,
      }, 0);
      this.mainSeries = s as unknown as ISeriesApi<"Line">;
    } else {
      const s = this.chart.addSeries(CandlestickSeries, {
        upColor: this.upColor,
        downColor: this.downColor,
        borderVisible: false,
        borderUpColor: this.upColor,
        borderDownColor: this.downColor,
        wickUpColor: this.upColor,
        wickDownColor: this.downColor,
        priceFormat: this.mainPriceFormat(),
        priceLineVisible: true,
        lastValueVisible: true,
      }, 0);
      this.mainSeries = s as unknown as ISeriesApi<"Candlestick">;
    }
    const mainSeries = this.mainSeries as unknown as ISeriesApi<"Candlestick">;
    // Invisible guide series that extends the time scale to the forecast end time (so overlay SVG can anchor the cone to real chart time coordinates).
    const guide = this.chart.addSeries(LineSeries, {
      color: "transparent",
      lineVisible: false,
      lastValueVisible: false,
      priceLineVisible: false,
      crosshairMarkerVisible: false,
      pointMarkersVisible: false,
      priceFormat: this.mainPriceFormat(),
    }, 0);
    this.coneGuide = guide;
    this.markersApi = createSeriesMarkers(mainSeries as unknown as ISeriesApi<"Candlestick">, []);

    // Volume pane (pane 1) when enabled
    let nextPane = 1;
    if (this.opts.showVolume) {
      this.volumeSeries = this.chart.addSeries(HistogramSeries, {
        priceFormat: { type: "volume" },
        priceScaleId: "",
        lastValueVisible: false,
        priceLineVisible: false,
      }, 1);
      this.volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.12, bottom: 0 } });
      nextPane = 2;
    }

    // Overlay indicators on pane 0
    const overlayConfigs = this.opts.configs.filter((c) => c.visible !== false && c.pane === "overlay");
    const oscillatorConfigs = this.opts.configs.filter((c) => c.visible !== false && c.pane === "oscillator" && c.indicatorId !== "volume");
    let overlayColorIdx = 0;
    for (const cfg of overlayConfigs) {
      const defOutputs = this.outputsFor(cfg);
      const baseColor = cfg.color ?? OVERLAY_COLORS[overlayColorIdx++ % OVERLAY_COLORS.length]!;
      const psar = cfg.indicatorId === "psar";
      for (const out of defOutputs) {
        const color = cfg.color ? cfg.color : out === defOutputs[0] ? baseColor : (OUTPUT_COLORS[out] ?? baseColor);
        const line = this.chart.addSeries(LineSeries, {
          color,
          lineWidth: out === defOutputs[0] ? 2 : 1,
          lineStyle: out === defOutputs[0] ? LineStyle.Solid : out === "poc" ? LineStyle.Solid : LineStyle.Dashed,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          ...(psar ? { lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: 2 } : {}),
        }, 0);
        this.indicatorSeries.push(line);
      }
    }

    // Oscillator panes
    let paneStrength: number[] = [0.55];
    for (let i = 0; i < oscillatorConfigs.length; i++) {
      const cfg = oscillatorConfigs[i]!;
      const def = this.indicatorDef(cfg.indicatorId);
      const paneIndex = nextPane + i;
      const baseColor = cfg.color ?? OVERLAY_COLORS[i % OVERLAY_COLORS.length]!;
      const outputs = def?.outputs ?? Object.keys({});
      for (const out of outputs) {
        if (cfg.indicatorId === "macd" && out === "histogram") {
          const hist = this.chart.addSeries(HistogramSeries, {
            color: this.upColor,
            priceFormat: { type: "price", precision: this.precision(), minMove: this.opts.tickSize },
            lastValueVisible: false,
            priceLineVisible: false,
          }, paneIndex);
          this.indicatorSeries.push(hist);
          continue;
        }
        const color = cfg.color && outputs.indexOf(out) === 0 ? cfg.color : (OUTPUT_COLORS[out] ?? baseColor);
        const line = this.chart.addSeries(LineSeries, {
          color,
          lineWidth: 1,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
          priceFormat: def?.format === "price" ? { type: "price", precision: this.precision(), minMove: this.opts.tickSize } : { type: "price", precision: 2, minMove: 0.01 },
        }, paneIndex);
        this.indicatorSeries.push(line);
      }
      paneStrength.push(oscillatorConfigs.length <= 2 ? 0.18 : 0.15);
    }
    if (this.opts.showVolume) paneStrength.splice(1, 0, 0.14);
    const panes = this.chart.panes();
    const total = paneStrength.reduce((a, b) => a + b, 0);
    panes.forEach((pane, idx) => {
      const factor = paneStrength[idx] ?? 0.12;
      try {
        pane.setStretchFactor(factor / total * panes.length);
      } catch {
        // pane API may not be ready for tiny panes
      }
    });

    this.applyBarsData(false);
    this.applyIndicators();
    this.applyConeGuide();
    this.applyMarkers();
  }

  private outputsFor(cfg: IndicatorConfig): string[] {
    switch (cfg.indicatorId) {
      case "bollinger":
      case "keltner":
      case "donchian":
        return ["middle", "upper", "lower"];
      case "vwap":
        return (cfg.params.bands as boolean) === false ? ["vwap"] : ["vwap", "upper1", "lower1", "upper2", "lower2"];
      case "ichimoku":
        return ["tenkan", "kijun", "senkouA", "senkouB"];
      case "supertrend":
        return ["supertrend"];
      case "psar":
        return ["psar"];
      case "volprofile":
        return ["poc", "vah", "val"];
      case "pivots":
        return ["p", "r1", "r2", "r3", "s1", "s2", "s3"];
      default:
        return [this.indicatorDef(cfg.indicatorId)?.outputs[0] ?? cfg.indicatorId];
    }
  }

  private indicatorDef(id: string) {
    try {
      return getIndicatorDef(id);
    } catch {
      return null;
    }
  }

  private sec(ms: number): UTCTimestamp {
    return Math.floor(ms / 1000) as UTCTimestamp;
  }

  private applyBarsData(includeGuide: boolean, preserveRange?: { from: number; to: number } | null): void {
    if (this.opts.chartType === "line") {
      const series = this.mainSeries as unknown as ISeriesApi<"Line">;
      series.setData(this.bars.map((b) => ({ time: this.sec(b.t), value: b.c })));
    } else {
      const series = this.mainSeries as unknown as ISeriesApi<"Candlestick">;
      series.setData(this.bars.map((b) => ({ time: this.sec(b.t), open: b.o, high: b.h, low: b.l, close: b.c })));
    }
    if (this.volumeSeries) {
      const vol = this.bars.map((b) => ({ time: this.sec(b.t), value: b.v, color: b.c >= b.o ? `${this.upColor}99` : `${this.downColor}99` }));
      this.volumeSeries.setData(vol);
    }
    this.barBySec = new Map(this.bars.map((b) => [this.sec(b.t), b]));
    if (preserveRange) {
      try {
        this.chart.timeScale().setVisibleLogicalRange(preserveRange);
      } catch {
        // ignore invalid range
      }
    } else if (this.bars.length) {
      const len = this.bars.length;
      const from = Math.max(0, len - (len > 260 ? 160 : len));
      this.chart.timeScale().setVisibleLogicalRange({ from, to: len + 8 });
    }
    void includeGuide;
  }

  private applyIndicators(): void {
    if (!this.bars.length) return;
    this.clearPriceLines();
    // Include hidden warm-up bars in indicator computation (used by replay so first visible bars have valid warm-up values).
    const combined = [...this.warmupBars, ...this.bars].map((b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }));
    const off = this.warmupBars.length;
    const tz = this.opts.timezone;
    const slice = (arr: Array<number | null>) => arr.slice(off, off + this.bars.length);
    let overlayIdx = 0;
    for (const cfg of this.opts.configs.filter((c) => c.visible !== false && c.pane === "overlay")) {
      const outputs = this.outputsFor(cfg);
      for (const out of outputs) {
        const series = this.indicatorSeries[overlayIdx++] as ISeriesApi<"Line"> | undefined;
        if (!series) continue;
        const comp = computeSeries(cfg.indicatorId, cfg.params, combined, { timezone: tz });
        const arr = slice(comp.values[out] ?? []);
        const data: Array<{ time: UTCTimestamp; value: number }> = [];
        for (let i = 0; i < this.bars.length; i++) {
          const v = arr[i];
          if (v != null && Number.isFinite(v)) data.push({ time: this.sec(this.bars[i]!.t), value: v });
        }
        series.setData(data);
      }
    }
    // oscillators
    for (const cfg of this.opts.configs.filter((c) => c.visible !== false && c.pane === "oscillator" && c.indicatorId !== "volume")) {
      const def = this.indicatorDef(cfg.indicatorId);
      if (!def) continue;
      const comp = computeSeries(cfg.indicatorId, cfg.params, combined, { timezone: tz });
      for (const out of def.outputs) {
        const series = this.indicatorSeries[overlayIdx++] as ISeriesApi<"Line"> | ISeriesApi<"Histogram"> | undefined;
        if (!series) continue;
        const arr = slice(comp.values[out] ?? []);
        // clear display so old price lines don't stick around on recompute
        if (cfg.indicatorId === "macd" && out === "histogram") {
          const hist = series as ISeriesApi<"Histogram">;
          hist.setData(
            arr.map((v, i) => ({
              time: this.sec(this.bars[i]!.t),
              value: v ?? 0,
              color: v != null && v >= 0 ? `${this.upColor}CC` : `${this.downColor}CC`,
            })).filter((p, i) => arr[i] != null),
          );
          continue;
        }
        const line = series as ISeriesApi<"Line">;
        const data = arr
          .map((v, i) => ({ time: this.sec(this.bars[i]!.t), value: v }))
          .filter((p): p is { time: UTCTimestamp; value: number } => p.value != null && Number.isFinite(p.value));
        line.setData(data);
        if (data.length) {
          const levels = def.levels ?? [];
          for (const lvl of levels) {
            line.createPriceLine({ price: lvl, color: "#3A4B5F", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: "" });
          }
        }
      }
    }
  }

  /** Hidden warm-up bars included in indicator math but never drawn (replay mode). */
  setWarmupBars(bars: Bar[]): void {
    this.warmupBars = [...bars].sort((a, b) => a.t - b.t);
    this.applyIndicators();
  }

  /** Remove any price lines currently attached to an indicator series (used before re-setting data). */
  private clearPriceLines(): void {
    for (const s of this.indicatorSeries) {
      try {
        const lines = (s as unknown as { priceLines?: () => Array<{ price: number }> }).priceLines?.();
        if (lines && Array.isArray(lines)) {
          for (const pl of lines) {
            (s as unknown as { removePriceLine?: (line: unknown) => void }).removePriceLine?.(pl);
          }
        }
      } catch {
        // ignore
      }
    }
  }

  private applyConeGuide(): void {
    if (!this.coneGuide) return;
    const f = this.forecast;
    if (!this.opts.showCone || !f || f.status !== "ok" || f.anchorPrice == null || f.quantiles == null) {
      this.coneGuide.setData([]);
      return;
    }
    const intervalMs = INTERVAL_MS[this.opts.interval];
    const anchorTime = this.sec(f.asOf - intervalMs);
    const endTime = this.sec(f.asOf + f.horizonMinutes * 60_000);
    this.coneGuide.setData([
      { time: anchorTime, value: f.anchorPrice },
      { time: endTime, value: f.anchorPrice * (1 + f.quantiles.p50) },
    ]);
  }

  private applyMarkers(): void {
    if (!this.markersApi) return;
    const markers: SeriesMarker<Time>[] = this.markers.map((m) => ({
      time: this.sec(m.barTimeMs),
      position: m.directionHint === "up" || m.directionHint === "long" ? "belowBar" : "aboveBar",
      color: m.kind === "forecast" ? FORECAST_COLOR : m.kind === "volatility" ? "#F5A524" : m.kind === "session" ? "#4CC3FF" : m.directionHint === "down" ? this.downColor : this.upColor,
      shape: m.kind === "forecast" ? "circle" : m.kind === "volatility" ? "square" : m.kind === "session" ? "arrowUp" : m.directionHint === "down" ? "arrowDown" : "arrowUp",
      text: m.kind === "forecast" ? "F" : m.kind === "volatility" ? "V" : m.kind === "session" ? "OR" : m.ruleId.includes("rsi") ? "RSI" : m.ruleId.includes("vwap") ? "VWAP" : m.ruleId.includes("macd") ? "MACD" : "EMA",
      size: 1,
    }));
    this.markersApi.setMarkers(markers);
  }

  private attachChartEvents(): void {
    this.crosshairHandler = (param: MouseEventParams<Time>) => {
      if (!this.opts.onCrosshair) return;
      if (!param.time || !param.point) {
        this.opts.onCrosshair(null);
        return;
      }
      const tSec = typeof param.time === "number" ? param.time : NaN;
      const bar = this.barBySec.get(tSec as unknown as UTCTimestamp);
      if (!bar) {
        this.opts.onCrosshair(null);
        return;
      }
      this.opts.onCrosshair({ t: bar.t, o: bar.o, h: bar.h, l: bar.l, c: bar.c, v: bar.v });
    };
    this.chart.subscribeCrosshairMove(this.crosshairHandler);
    this.rangeHandler = (range) => {
      if (!range) {
        this.opts.onVisibleRangeChange?.(null);
        return;
      }
      const r = { from: Number(range.from), to: Number(range.to) };
      this.opts.onVisibleRangeChange?.(r);
      const len = this.bars.length;
      if (len > 0) {
        const back = r.to < len - 2;
        this.opts.onScrolledBackChange?.(back);
      }
    };
    this.chart.timeScale().subscribeVisibleLogicalRangeChange(this.rangeHandler);
  }

  /** Replace all bars and repaint (e.g., REST merge, replay seek, resync). */
  setBars(bars: Bar[]): void {
    this.bars = [...bars].sort((a, b) => a.t - b.t).slice(-SERIES_LIMIT);
    this.applyBarsData(false);
    this.applyIndicators();
    this.applyConeGuide();
    this.applyMarkers();
  }

  /** Incrementally update/replace a bar (forming or closed). */
  updateBar(bar: Bar): void {
    const idx = this.bars.findIndex((b) => b.t === bar.t);
    if (idx >= 0) {
      this.bars[idx] = { ...bar };
    } else if (!this.bars.length || bar.t > this.bars[this.bars.length - 1]!.t) {
      this.bars.push({ ...bar });
    } else {
      // Out-of-order correction for an older bar: rebuild sorted
      this.bars.push({ ...bar });
      this.bars.sort((a, b) => a.t - b.t);
      this.applyBarsData(false);
      this.applyIndicators();
      this.applyConeGuide();
      return;
    }
    if (this.bars.length > SERIES_LIMIT) this.bars.shift();
    const t = this.sec(bar.t);
    if (this.opts.chartType === "line") {
      (this.mainSeries as unknown as ISeriesApi<"Line">).update({ time: t, value: bar.c });
    } else {
      (this.mainSeries as unknown as ISeriesApi<"Candlestick">).update({ time: t, open: bar.o, high: bar.h, low: bar.l, close: bar.c });
    }
    if (this.volumeSeries) {
      this.volumeSeries.update({ time: t, value: bar.v, color: bar.c >= bar.o ? `${this.upColor}99` : `${this.downColor}99` });
    }
    this.barBySec.set(t, this.bars[idx >= 0 ? idx : this.bars.length - 1]!);
    // Indicator recompute on price updates (cost is modest for ~1k bars; throttled by WS tick rate).
    this.applyIndicators();
  }

  mergeBar(bar: Bar): void {
    this.updateBar(bar);
  }

  getBars(): Bar[] {
    return this.bars;
  }

  setForecast(forecast: Forecast | null, showCone = this.opts.showCone): void {
    this.forecast = forecast;
    this.opts.showCone = showCone;
    this.applyConeGuide();
  }

  setShowCone(show: boolean): void {
    this.opts.showCone = show;
    this.applyConeGuide();
  }

  setEventMarkers(markers: ChartEventMarker[]): void {
    this.markers = markers;
    this.applyMarkers();
  }

  setVisibleRange(range: { from: number; to: number } | null): void {
    if (!range) return;
    try {
      this.chart.timeScale().setVisibleLogicalRange(range);
    } catch {
      // ignore
    }
  }

  /** Rebuild the chart with new layout/config (panes are recreated cleanly). */
  setLayout(partial: Partial<Pick<ChartAdapterOptions, "configs" | "showVolume" | "logScale" | "chartType" | "colorBlind" | "interval" | "timezone" | "tickSize">>): void {
    if (this.destroyed) return;
    let savedRange: { from: number; to: number } | null = null;
    try {
      const r = this.chart.timeScale().getVisibleLogicalRange();
      if (r) savedRange = { from: Number(r.from), to: Number(r.to) };
    } catch {
      // ignore
    }
    const prevLen = this.bars.length;
    Object.assign(this.opts, partial);
    try {
      this.chart.unsubscribeCrosshairMove(this.crosshairHandler!);
      if (this.rangeHandler) this.chart.timeScale().unsubscribeVisibleLogicalRangeChange(this.rangeHandler);
    } catch {
      // ignore
    }
    this.chart.remove();
    this.chart = this.createFreshChart();
    this.buildSeries();
    this.attachChartEvents();
    if (prevLen > 0) {
      // Maintain the same logical window relative to the right edge if possible.
      if (savedRange) {
        const shift = prevLen - this.bars.length;
        try {
          this.chart.timeScale().setVisibleLogicalRange({ from: savedRange.from + shift, to: savedRange.to + shift });
        } catch {
          // ignore
        }
      }
    }
  }

  goToLatest(): void {
    const len = this.bars.length;
    if (!len) return;
    if (this.opts.chartType === "line") {
      this.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, len - 160), to: len + 8 });
    } else {
      this.chart.timeScale().scrollToRealTime();
    }
  }

  /* ---------- coordinate conversions (drawing / cone overlay) ---------- */

  /** Time→x that also works for times between bars and for future times (drawings across timeframes). */
  timeToX(ms: number): number | null {
    const exact = this.chart.timeScale().timeToCoordinate(this.sec(ms));
    if (exact != null) return Number(exact);
    const len = this.bars.length;
    if (!len) return null;
    const intervalMs = INTERVAL_MS[this.opts.interval];
    // Find logical index by time interpolation
    let lo = 0;
    let hi = len - 1;
    if (ms <= this.bars[0]!.t) {
      const logical = (ms - this.bars[0]!.t) / intervalMs;
      const x = this.chart.timeScale().logicalToCoordinate(logical as Logical);
      return x == null ? null : Number(x);
    }
    if (ms >= this.bars[len - 1]!.t) {
      const lastIdx = len - 1;
      const logical = lastIdx + (ms - this.bars[lastIdx]!.t) / intervalMs;
      const x = this.chart.timeScale().logicalToCoordinate(logical as Logical);
      return x == null ? null : Number(x);
    }
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.bars[mid]!.t <= ms) lo = mid;
      else hi = mid;
    }
    const t0 = this.bars[lo]!.t;
    const t1 = this.bars[hi]!.t;
    const logical = lo + (t1 > t0 ? (ms - t0) / (t1 - t0) : 0);
    const x = this.chart.timeScale().logicalToCoordinate(logical as Logical);
    return x == null ? null : Number(x);
  }

  xToTime(x: number): number | null {
    const logical = this.chart.timeScale().coordinateToLogical(x);
    const len = this.bars.length;
    if (logical == null) return null;
    if (!len) {
      const t = this.chart.timeScale().coordinateToTime(x);
      return t == null ? null : Number(t) * 1000;
    }
    const intervalMs = INTERVAL_MS[this.opts.interval];
    const l = Number(logical);
    if (l <= 0) return Math.round(this.bars[0]!.t + l * intervalMs);
    if (l >= len - 1) {
      const last = this.bars[len - 1]!.t;
      return Math.round(last + (l - (len - 1)) * intervalMs);
    }
    const i = Math.floor(l);
    const frac = l - i;
    const t0 = this.bars[i]!.t;
    const t1 = this.bars[i + 1]!.t;
    return Math.round(t0 + frac * (t1 - t0));
  }

  priceToY(price: number): number | null {
    const y = this.mainSeries.priceToCoordinate(price);
    return y == null ? null : Number(y);
  }

  yToPrice(y: number): number | null {
    const p = this.mainSeries.coordinateToPrice(y);
    return p == null ? null : Number(p);
  }

  getSize(): { width: number; height: number } {
    return { width: this.opts.container.clientWidth, height: this.opts.container.clientHeight };
  }

  getMainPaneHeight(): number {
    try {
      return this.chart.paneSize(0).height;
    } catch {
      return this.opts.container.clientHeight;
    }
  }

  goToTime(ms: number): void {
    const x = this.timeToX(ms);
    if (x != null) {
      try {
        const logical = this.chart.timeScale().coordinateToLogical(x);
        if (logical != null) {
          const range = this.chart.timeScale().getVisibleLogicalRange();
          const span = range ? Number(range.to) - Number(range.from) : 160;
          const center = Number(logical);
          this.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, center - span / 2), to: center + span / 2 });
        }
      } catch {
        // ignore
      }
    }
  }

  /** Update marker labels for replay event tooltips (uses lightweight-charts crosshair only). */
  getMarkers(): ChartEventMarker[] {
    return this.markers;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.resizeObserver) this.resizeObserver.disconnect();
    try {
      if (this.crosshairHandler) this.chart.unsubscribeCrosshairMove(this.crosshairHandler);
      if (this.rangeHandler) this.chart.timeScale().unsubscribeVisibleLogicalRangeChange(this.rangeHandler);
      this.chart.remove();
    } catch {
      // ignore
    }
  }
}

function getIndicatorDef(id: string) {
  return getIndicator(id);
}

export function formatPrice(price: number, tickSize: number): string {
  if (!Number.isFinite(price)) return "—";
  const digits = tickSize >= 0.01 ? 2 : tickSize >= 0.001 ? 3 : 4;
  return price.toFixed(digits);
}

export type { Session, Instrument, RecapEvent };
export { INTERVAL_MS };
