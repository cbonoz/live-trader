import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Drawing, DrawingKind, DrawingPoint, DrawingStyle, Forecast, IndicatorConfig, Interval } from "@livetrader/contracts";
import { INTERVAL_MS } from "@livetrader/contracts";
import { ChartAdapter, FORECAST_COLOR, type ChartCrosshairInfo, type ChartEventMarker } from "@livetrader/chart";
import { cn, fmtPrice, fmtSignedPrice, priceDigits } from "../lib/format";
import type { DrawingTool } from "../state/workspace";

export interface ChartCanvasHandle {
  setBars: (bars: import("@livetrader/contracts").Bar[]) => void;
  updateBar: (bar: import("@livetrader/contracts").Bar) => void;
  setForecast: (f: Forecast | null) => void;
  setWarmupBars: (bars: import("@livetrader/contracts").Bar[]) => void;
  setMarkers: (markers: ChartEventMarker[]) => void;
  goToLatest: () => void;
  goToTime: (ms: number) => void;
  getBars: () => import("@livetrader/contracts").Bar[];
  getAdapter: () => ChartAdapter | null;
  refreshOverlay: () => void;
}

export interface ChartCanvasProps {
  instrumentId: string;
  interval: Interval;
  timezone: string;
  tickSize: number;
  configs: IndicatorConfig[];
  showVolume: boolean;
  logScale: boolean;
  chartType: "candles" | "line";
  colorBlind: boolean;
  showCone: boolean;
  forecast: Forecast | null;
  onCrosshair?: (info: ChartCrosshairInfo | null) => void;
  onScrolledBackChange?: (back: boolean) => void;
  onVisibleRangeChange?: (range: { from: number; to: number } | null) => void;
  drawings?: Drawing[];
  selectedDrawingId?: string | null;
  drawingTool?: DrawingTool;
  editMode?: boolean;
  lockAll?: boolean;
  hideAll?: boolean;
  onCreateDrawing?: (input: { kind: DrawingKind; points: DrawingPoint[]; style?: DrawingStyle }) => void;
  onUpdateDrawingPoints?: (id: string, points: DrawingPoint[], style?: DrawingStyle) => void;
  onSelectDrawing?: (id: string | null) => void;
  onDeleteDrawing?: (id: string) => void;
}

const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const DRAW_COLORS: Record<string, string> = {
  trendline: "#4C8DFF",
  horizontal: "#F5A524",
  ray: "#4CC3FF",
  rectangle: "#8B7CFF",
  channel: "#1FCB8A",
  fib: "#F5A524",
  text: "#E6EDF3",
  measure: "#4CC3FF",
};

interface TempDraft {
  kind: DrawingKind;
  points: DrawingPoint[];
}

function requiredPoints(kind: DrawingKind): number {
  if (kind === "horizontal" || kind === "text") return 1;
  if (kind === "channel") return 3;
  return 2;
}

function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function formatElapsed(ms: number): string {
  const abs = Math.abs(ms);
  const minutes = Math.round(abs / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

export const ChartCanvas = forwardRef<ChartCanvasHandle, ChartCanvasProps>(function ChartCanvas(props, ref) {
  const {
    instrumentId,
    interval,
    timezone,
    tickSize,
    configs,
    showVolume,
    logScale,
    chartType,
    colorBlind,
    showCone,
    forecast,
    drawings = [],
    selectedDrawingId = null,
    drawingTool = "cursor",
    editMode = false,
    lockAll = false,
    hideAll = false,
  } = props;

  const wrapRef = useRef<HTMLDivElement>(null);
  const chartHostRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const adapterRef = useRef<ChartAdapter | null>(null);
  const cbRef = useRef(props);
  cbRef.current = props;
  const rafRef = useRef<number | null>(null);
  const [overlayVersion, setOverlayVersion] = useState(0);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [draft, setDraft] = useState<TempDraft | null>(null);
  const draftRef = useRef<TempDraft | null>(null);
  draftRef.current = draft;
  const [hoverPoint, setHoverPoint] = useState<DrawingPoint | null>(null);
  const hoverRef = useRef<DrawingPoint | null>(null);
  hoverRef.current = hoverPoint;
  const [drag, setDrag] = useState<{ id: string; points: DrawingPoint[]; pointIndex: number } | null>(null);
  const dragRef = useRef<{ id: string; points: DrawingPoint[]; pointIndex: number } | null>(null);
  dragRef.current = drag;
  const [textDraft, setTextDraft] = useState<{ point: DrawingPoint; value: string } | null>(null);
  const [canvasReady, setCanvasReady] = useState(false);

  const bump = useCallback(() => {
    if (rafRef.current != null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      setOverlayVersion((v) => v + 1);
    });
  }, []);

  // Create adapter once.
  useEffect(() => {
    if (!chartHostRef.current) return;
    const adapter = new ChartAdapter({
      container: chartHostRef.current,
      timezone,
      tickSize,
      interval,
      configs,
      showVolume,
      logScale,
      chartType,
      showCone,
      colorBlind,
      onCrosshair: (info) => cbRef.current.onCrosshair?.(info),
      onVisibleRangeChange: (range) => {
        cbRef.current.onVisibleRangeChange?.(range);
        bump();
      },
      onScrolledBackChange: (back) => cbRef.current.onScrolledBackChange?.(back),
    });
    adapterRef.current = adapter;
    setCanvasReady(true);
    setSize(adapter.getSize());
    bump();
    const ro = new ResizeObserver(() => {
      if (!wrapRef.current) return;
      setSize({ width: wrapRef.current.clientWidth, height: wrapRef.current.clientHeight });
      bump();
    });
    if (wrapRef.current) ro.observe(wrapRef.current);
    return () => {
      ro.disconnect();
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      adapter.destroy();
      adapterRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Rebuild chart when layout-affecting props change.
  const layoutKey = useMemo(
    () =>
      JSON.stringify({
        configs: configs.map((c) => [c.key, c.visible, c.color, c.pane, c.paneIndex]),
        showVolume,
        logScale,
        chartType,
        colorBlind,
        interval,
        timezone,
        tickSize,
      }),
    [configs, showVolume, logScale, chartType, colorBlind, interval, timezone, tickSize],
  );
  const firstLayoutRef = useRef(true);
  useEffect(() => {
    if (firstLayoutRef.current) {
      firstLayoutRef.current = false;
      return;
    }
    const adapter = adapterRef.current;
    if (!adapter) return;
    adapter.setLayout({ configs, showVolume, logScale, chartType, colorBlind, interval, timezone, tickSize });
    adapter.setForecast(cbRef.current.forecast, cbRef.current.showCone);
    setSize(adapter.getSize());
    bump();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey]);

  useEffect(() => {
    adapterRef.current?.setForecast(forecast, showCone);
    bump();
  }, [forecast, showCone, bump]);

  useEffect(() => {
    // drawings / selection / tool changes repaint overlay
    bump();
  }, [drawings, selectedDrawingId, drawingTool, editMode, lockAll, hideAll, draft, hoverPoint, drag, bump]);

  useEffect(() => {
    if (drawingTool === "cursor") {
      setDraft(null);
      setHoverPoint(null);
    }
  }, [drawingTool]);

  useImperativeHandle(
    ref,
    () => ({
      setBars: (bars) => {
        adapterRef.current?.setBars(bars);
        bump();
      },
      updateBar: (bar) => {
        adapterRef.current?.updateBar(bar);
        bump();
      },
      setForecast: (f) => {
        adapterRef.current?.setForecast(f, cbRef.current.showCone);
        bump();
      },
      setWarmupBars: (bars) => {
        adapterRef.current?.setWarmupBars(bars);
        bump();
      },
      setMarkers: (markers) => {
        adapterRef.current?.setEventMarkers(markers);
      },
      goToLatest: () => adapterRef.current?.goToLatest(),
      goToTime: (ms) => adapterRef.current?.goToTime(ms),
      getBars: () => adapterRef.current?.getBars() ?? [],
      getAdapter: () => adapterRef.current,
      refreshOverlay: () => bump(),
    }),
    [bump],
  );

  const snapPoint = useCallback(
    (x: number, y: number): DrawingPoint | null => {
      const adapter = adapterRef.current;
      if (!adapter) return null;
      const mainH = adapter.getMainPaneHeight();
      if (y < 0 || y > mainH) return null;
      const rawT = adapter.xToTime(x);
      const rawP = adapter.yToPrice(y);
      if (rawT == null || rawP == null || !Number.isFinite(rawP)) return null;
      const bars = adapter.getBars();
      const step = INTERVAL_MS[interval];
      let t = Math.round(rawT / step) * step;
      if (bars.length) {
        const first = bars[0]!.t;
        t = first + Math.round((rawT - first) / step) * step;
      }
      const digits = priceDigits(tickSize);
      const price = Number((Math.round(rawP / tickSize) * tickSize).toFixed(digits));
      return { time: t, price };
    },
    [interval, tickSize],
  );

  const localPoint = (e: React.PointerEvent): { x: number; y: number } | null => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return null;
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  /** Pixel projection of a point list for the current chart transform. */
  const project = useCallback(
    (points: DrawingPoint[]): Array<{ x: number; y: number } | null> => {
      const adapter = adapterRef.current;
      if (!adapter) return points.map(() => null);
      return points.map((p) => {
        const x = adapter.timeToX(p.time);
        const y = adapter.priceToY(p.price);
        return x == null || y == null ? null : { x, y };
      });
    },
    // overlayVersion participates so re-render recomputes
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [overlayVersion],
  );

  const effectiveDrawings = useMemo(() => {
    return drawings
      .map((d) => {
        const dr = drag && drag.id === d.id ? { ...d, points: drag.points } : d;
        return { ...dr, _locked: dr.locked || lockAll };
      })
      .filter((d) => !hideAll && d.visible)
      .sort((a, b) => a.zIndex - b.zIndex);
  }, [drawings, drag, lockAll, hideAll]);

  const hitTest = (px: number, py: number): { id: string; pointIndex: number | null } | null => {
    const w = size.width;
    // anchors of selected drawing take priority
    for (let i = effectiveDrawings.length - 1; i >= 0; i--) {
      const d = effectiveDrawings[i]!;
      if (d.id === selectedDrawingId) {
        const pts = project(d.points);
        for (let j = 0; j < pts.length; j++) {
          const p = pts[j];
          if (p && Math.hypot(px - p.x, py - p.y) <= 9) return { id: d.id, pointIndex: j };
        }
      }
    }
    for (let i = effectiveDrawings.length - 1; i >= 0; i--) {
      const d = effectiveDrawings[i]!;
      const pts = project(d.points);
      if (pts.some((p) => p == null)) continue;
      const pp = pts as Array<{ x: number; y: number }>;
      let hit = false;
      switch (d.kind) {
        case "horizontal":
          hit = Math.abs(py - pp[0]!.y) <= 7;
          break;
        case "trendline":
          hit = distToSegment(px, py, pp[0]!.x, pp[0]!.y, pp[1]!.x, pp[1]!.y) <= 7;
          break;
        case "ray": {
          const dx = pp[1]!.x - pp[0]!.x;
          const dy = pp[1]!.y - pp[0]!.y;
          const len = Math.hypot(dx, dy) || 1;
          const ex = pp[0]!.x + (dx / len) * (w + 100);
          const ey = pp[0]!.y + (dy / len) * (w + 100);
          hit = distToSegment(px, py, pp[0]!.x, pp[0]!.y, ex, ey) <= 7;
          break;
        }
        case "rectangle": {
          const [a, b] = pp as [{ x: number; y: number }, { x: number; y: number }];
          const x1 = Math.min(a.x, b.x);
          const x2 = Math.max(a.x, b.x);
          const y1 = Math.min(a.y, b.y);
          const y2 = Math.max(a.y, b.y);
          hit = px >= x1 - 5 && px <= x2 + 5 && py >= y1 - 5 && py <= y2 + 5;
          break;
        }
        case "channel": {
          const [a, b, c] = pp as Array<{ x: number; y: number }>;
          const dx = c!.x - a!.x;
          const dy = c!.y - a!.y;
          hit = distToSegment(px, py, a!.x, a!.y, b!.x, b!.y) <= 7 || distToSegment(px, py, a!.x + dx, a!.y + dy, b!.x + dx, b!.y + dy) <= 7;
          if (!hit) {
            const minX = Math.min(a!.x, b!.x, a!.x + dx, b!.x + dx);
            const maxX = Math.max(a!.x, b!.x, a!.x + dx, b!.x + dx);
            const minY = Math.min(a!.y, b!.y, a!.y + dy, b!.y + dy);
            const maxY = Math.max(a!.y, b!.y, a!.y + dy, b!.y + dy);
            hit = px >= minX && px <= maxX && py >= minY && py <= maxY;
          }
          break;
        }
        case "fib": {
          const [a, b] = pp as Array<{ x: number; y: number }>;
          const x1 = Math.min(a!.x, b!.x) - 4;
          const x2 = Math.max(a!.x, b!.x) + 4;
          const y1 = Math.min(a!.y, b!.y) - 4;
          const y2 = Math.max(a!.y, b!.y) + 4;
          hit = px >= x1 && px <= x2 && py >= y1 && py <= y2;
          break;
        }
        case "text": {
          const a = pp[0]!;
          const text = String(d.style.text ?? "Note");
          hit = px >= a.x - 4 && px <= a.x + text.length * 7 + 16 && py >= a.y - 20 && py <= a.y + 6;
          break;
        }
        case "measure": {
          hit = distToSegment(px, py, pp[0]!.x, pp[0]!.y, pp[1]!.x, pp[1]!.y) <= 9;
          break;
        }
      }
      if (hit) return { id: d.id, pointIndex: null };
    }
    return null;
  };

  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button !== 0) return;
    const lp = localPoint(e);
    if (!lp) return;
    const adapter = adapterRef.current;
    if (!adapter) return;
    const pt = snapPoint(lp.x, lp.y);
    if (!pt) return;

    if (drawingTool !== "cursor") {
      e.preventDefault();
      if (drawingTool === "text") {
        setTextDraft({ point: pt, value: "" });
        return;
      }
      if (drawingTool === "horizontal") {
        cbRef.current.onCreateDrawing?.({ kind: "horizontal", points: [pt] });
        return;
      }
      const cur = draftRef.current;
      if (!cur) {
        setDraft({ kind: drawingTool as DrawingKind, points: [pt] });
        return;
      }
      const nextPoints = [...cur.points, pt];
      if (nextPoints.length >= requiredPoints(cur.kind)) {
        cbRef.current.onCreateDrawing?.({ kind: cur.kind, points: nextPoints });
        setDraft(null);
      } else {
        setDraft({ kind: cur.kind, points: nextPoints });
      }
      return;
    }

    if (!editMode) return;
    e.preventDefault();
    if (selectedDrawingId) {
      const hit = hitTest(lp.x, lp.y);
      if (hit && hit.id === selectedDrawingId && hit.pointIndex != null) {
        const d = effectiveDrawings.find((x) => x.id === selectedDrawingId);
        if (d && !d._locked) {
          setDrag({ id: d.id, points: d.points.map((p) => ({ ...p })), pointIndex: hit.pointIndex });
          e.currentTarget.setPointerCapture(e.pointerId);
          return;
        }
      }
    }
    const hit = hitTest(lp.x, lp.y);
    if (hit) {
      cbRef.current.onSelectDrawing?.(hit.id);
      const d = effectiveDrawings.find((x) => x.id === hit.id);
      if (hit.pointIndex != null && d && !d._locked) {
        setDrag({ id: d.id, points: d.points.map((p) => ({ ...p })), pointIndex: hit.pointIndex });
        e.currentTarget.setPointerCapture(e.pointerId);
      }
    } else {
      cbRef.current.onSelectDrawing?.(null);
    }
  };

  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const lp = localPoint(e);
    if (!lp) return;
    const pt = snapPoint(lp.x, lp.y);
    if (dragRef.current) {
      if (!pt) return;
      setDrag((prev) => {
        if (!prev) return prev;
        const points = prev.points.map((p, i) => (i === prev.pointIndex ? pt : p));
        return { ...prev, points };
      });
      return;
    }
    if (drawingTool !== "cursor" || draftRef.current) {
      setHoverPoint(pt);
    }
  };

  const onPointerUp = (e: React.PointerEvent<SVGSVGElement>) => {
    const d = dragRef.current;
    if (d) {
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      setDrag(null);
      cbRef.current.onUpdateDrawingPoints?.(d.id, d.points);
    }
  };

  const onPointerLeave = () => {
    if (!dragRef.current) setHoverPoint(null);
  };

  // Keyboard editing for selected drawing: delete, nudge, escape.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      if (e.key === "Escape") {
        if (draftRef.current) {
          setDraft(null);
          setHoverPoint(null);
          e.stopPropagation();
          return;
        }
        if (textDraft) {
          setTextDraft(null);
          return;
        }
        if (cbRef.current.drawingTool && cbRef.current.drawingTool !== "cursor") {
          cbRef.current.onSelectDrawing?.(null);
        }
        return;
      }
      if (!editMode || !selectedDrawingId) return;
      const d = drawings.find((x) => x.id === selectedDrawingId);
      if (!d) return;
      if (d.locked || lockAll) return;
      if (e.key === "Delete" || e.key === "Backspace") {
        e.preventDefault();
        cbRef.current.onDeleteDrawing?.(d.id);
        return;
      }
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) {
        e.preventDefault();
        const mult = e.shiftKey ? 10 : 1;
        const stepT = INTERVAL_MS[interval] * mult * (e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0);
        const stepP = tickSize * mult * (e.key === "ArrowUp" ? 1 : e.key === "ArrowDown" ? -1 : 0);
        const pts = d.points.map((p) => ({ time: p.time + stepT, price: Number((p.price + stepP).toFixed(priceDigits(tickSize))) }));
        cbRef.current.onUpdateDrawingPoints?.(d.id, pts);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editMode, selectedDrawingId, drawings, lockAll, interval, tickSize, textDraft]);

  /* ---------------- rendering helpers ---------------- */

  const adapter = adapterRef.current;
  const mainHeight = adapter ? adapter.getMainPaneHeight() : size.height;
  const overlayActive = drawingTool !== "cursor" || editMode;
  const cursorStyle = drawingTool !== "cursor" ? "crosshair" : editMode ? (drag ? "grabbing" : "default") : "default";

  const renderForecastCone = () => {
    if (!adapter || !showCone || !forecast || forecast.status !== "ok" || forecast.anchorPrice == null || forecast.quantiles == null) return null;
    const intervalMs = INTERVAL_MS[interval];
    const anchorMs = forecast.asOf - intervalMs;
    const endMs = forecast.asOf + forecast.horizonMinutes * 60_000;
    const x0 = adapter.timeToX(anchorMs);
    const x1 = adapter.timeToX(endMs);
    const y0 = adapter.priceToY(forecast.anchorPrice);
    const p10 = forecast.anchorPrice * (1 + forecast.quantiles.p10);
    const p50 = forecast.anchorPrice * (1 + forecast.quantiles.p50);
    const p90 = forecast.anchorPrice * (1 + forecast.quantiles.p90);
    const y10 = adapter.priceToY(p10);
    const y50 = adapter.priceToY(p50);
    const y90 = adapter.priceToY(p90);
    if (x0 == null || x1 == null || y0 == null || y10 == null || y50 == null || y90 == null) return null;
    if (x1 < -50 || x0 > size.width + 50) return null;
    const labelX = Math.min(size.width - 138, Math.max(8, x1 - 132));
    const title = `Forecast cone · ${forecast.horizonMinutes}m ${forecast.modelKey} ${forecast.modelVersion}\nP(up) ${Math.round((forecast.directionProbUp ?? 0) * 100)}% · median ${(forecast.quantiles.p50 * 100).toFixed(2)}% · 80% range ${(forecast.quantiles.p10 * 100).toFixed(2)}% to ${(forecast.quantiles.p90 * 100).toFixed(2)}%\n80% price range ${fmtPrice(p10, tickSize)}–${fmtPrice(p90, tickSize)} · median ${fmtPrice(p50, tickSize)}\nAs of ${new Date(forecast.asOf).toISOString()} · horizon end +${forecast.horizonMinutes}m\nNot investment advice.`;
    return (
      <g data-testid="forecast-cone">
        <title>{title}</title>
        <polygon points={`${x0},${y0} ${x1},${y90} ${x1},${y10}`} fill={FORECAST_COLOR} fillOpacity={0.15} />
        <line x1={x0} y1={y0} x2={x1} y2={y90} stroke={FORECAST_COLOR} strokeOpacity={0.55} strokeWidth={1} strokeDasharray="4 3" />
        <line x1={x0} y1={y0} x2={x1} y2={y10} stroke={FORECAST_COLOR} strokeOpacity={0.55} strokeWidth={1} strokeDasharray="4 3" />
        <line x1={x0} y1={y0} x2={x1} y2={y50} stroke={FORECAST_COLOR} strokeWidth={2} />
        <circle cx={x0} cy={y0} r={3} fill={FORECAST_COLOR} />
        <circle cx={x1} cy={y50} r={4} fill="#0B0F14" stroke={FORECAST_COLOR} strokeWidth={2} />
        <g fontFamily="JetBrains Mono, ui-monospace, monospace" fontSize={10}>
          <text x={labelX} y={Math.max(12, Math.min(y50 - 10, y90 - 6))} fill="#C9C2FF">
            {forecast.horizonMinutes}m median {fmtPrice(p50, tickSize)} ({(forecast.quantiles.p50 * 100 >= 0 ? "+" : "") + (forecast.quantiles.p50 * 100).toFixed(2)}%)
          </text>
          <text x={labelX} y={Math.min(mainHeight - 20, y10 + 14)} fill="#A99FFF">
            p10 {fmtPrice(p10, tickSize)} · p90 {fmtPrice(p90, tickSize)}
          </text>
          <text x={labelX} y={Math.min(mainHeight - 6, y10 + 27)} fill="#A99FFF">
            80% band · P(up) {Math.round((forecast.directionProbUp ?? 0) * 100)}% · Not advice
          </text>
        </g>
      </g>
    );
  };

  const renderFilledDrawing = (d: Drawing, pts: Array<{ x: number; y: number }>, opts: { preview?: boolean; selected?: boolean; locked?: boolean }) => {
    const color = d.style.color ?? DRAW_COLORS[d.kind] ?? "#4C8DFF";
    const width = d.style.width ?? (opts.selected ? 2.5 : 1.5);
    const dash = d.style.dash === "dashed" ? "6 4" : d.style.dash === "dotted" ? "2 3" : undefined;
    const fillOpacity = d.style.fillOpacity ?? 0.12;
    const wrapped = (children: React.ReactNode, key?: string) => (
      <g key={key} opacity={opts.preview ? 0.8 : 1} data-drawing-id={d.id} data-drawing-kind={d.kind}>
        {children}
      </g>
    );
    const handles = opts.selected
      ? pts.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={5} fill="#0B0F14" stroke="#E6EDF3" strokeWidth={1.5} style={{ cursor: opts.locked ? "default" : "grab" }} />)
      : null;
    const common = { stroke: color, strokeWidth: width, strokeDasharray: dash, fill: "none" as const };
    switch (d.kind) {
      case "horizontal": {
        const y = pts[0]!.y;
        return wrapped(
          <>
            <line x1={0} y1={y} x2={size.width} y2={y} {...common} />
            <g transform={`translate(${size.width - 92}, ${y - 18})`}>
              <rect width={86} height={16} rx={3} fill="#111821" stroke={color} strokeOpacity={0.5} />
              <text x={6} y={11.5} fontSize={10} fontFamily="JetBrains Mono, monospace" fill={color}>
                {fmtPrice(d.points[0]!.price, tickSize)}
              </text>
            </g>
            {handles}
          </>,
        );
      }
      case "trendline": {
        const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
        return wrapped(
          <>
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} {...common} />
            {handles}
          </>,
        );
      }
      case "ray": {
        const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        const ex = a.x + (dx / len) * (size.width + 150);
        const ey = a.y + (dy / len) * (size.width + 150);
        return wrapped(
          <>
            <line x1={a.x} y1={a.y} x2={ex} y2={ey} {...common} />
            {handles}
          </>,
        );
      }
      case "rectangle": {
        const [a, b] = pts as [{ x: number; y: number }, { x: number; y: number }];
        const x = Math.min(a.x, b.x);
        const y = Math.min(a.y, b.y);
        const w = Math.abs(b.x - a.x);
        const h = Math.abs(b.y - a.y);
        return wrapped(
          <>
            <rect x={x} y={y} width={w} height={h} fill={color} fillOpacity={fillOpacity} stroke={color} strokeWidth={width} strokeDasharray={dash} />
            {handles}
          </>,
        );
      }
      case "channel": {
        const [a, b, c] = pts as Array<{ x: number; y: number }>;
        const dx = c!.x - a!.x;
        const dy = c!.y - a!.y;
        return wrapped(
          <>
            <polygon points={`${a!.x},${a!.y} ${b!.x},${b!.y} ${b!.x + dx},${b!.y + dy} ${a!.x + dx},${a!.y + dy}`} fill={color} fillOpacity={fillOpacity} />
            <line x1={a!.x} y1={a!.y} x2={b!.x} y2={b!.y} {...common} />
            <line x1={a!.x + dx} y1={a!.y + dy} x2={b!.x + dx} y2={b!.y + dy} {...common} />
            {handles}
          </>,
        );
      }
      case "fib": {
        const [a, b] = pts as Array<{ x: number; y: number }>;
        const x1 = Math.min(a!.x, b!.x);
        const x2 = Math.max(a!.x, b!.x);
        const reversed = Boolean(d.style.reversed);
        const levels = FIB_LEVELS.map((level) => {
          const price = d.points[1]!.price + (d.points[0]!.price - d.points[1]!.price) * (reversed ? 1 - level : level);
          const y = adapter?.priceToY(price);
          return { level, price, y };
        });
        return wrapped(
          <>
            <line x1={a!.x} y1={a!.y} x2={b!.x} y2={b!.y} stroke={color} strokeOpacity={0.5} strokeWidth={1} strokeDasharray="4 3" />
            {levels.map(({ level, price, y }) =>
              y == null ? null : (
                <g key={level}>
                  <line x1={x1} y1={y} x2={x2} y2={y} stroke={level === 0.5 || level === 0.618 ? color : `${color}AA`} strokeWidth={level === 0.618 ? 1.5 : 1} />
                  <text x={x2 + 4} y={y - 3} fontSize={10} fontFamily="JetBrains Mono, monospace" fill={color}>
                    {level} · {fmtPrice(price, tickSize)}
                  </text>
                </g>
              ),
            )}
            {handles}
          </>,
        );
      }
      case "text": {
        const a = pts[0]!;
        const text = String(d.style.text ?? "Note");
        const fontSize = d.style.fontSize ?? 12;
        const w = Math.max(30, text.length * fontSize * 0.62 + 14);
        return wrapped(
          <>
            <rect x={a.x - 4} y={a.y - fontSize - 6} width={w} height={fontSize + 12} rx={3} fill="#111821" fillOpacity={0.85} stroke={color} strokeOpacity={0.35} />
            <text x={a.x + 3} y={a.y - 1} fontSize={fontSize} fill={color}>
              {text}
            </text>
            {handles}
          </>,
        );
      }
      case "measure": {
        const a = pts[0]!;
        const b = pts[1]!;
        const p0 = d.points[0]!.price;
        const p1 = d.points[1]!.price;
        const delta = p1 - p0;
        const pct = p0 !== 0 ? (delta / p0) * 100 : 0;
        const bars = Math.round((d.points[1]!.time - d.points[0]!.time) / INTERVAL_MS[interval]);
        const elapsed = formatElapsed(d.points[1]!.time - d.points[0]!.time);
        const midX = Math.min(Math.max((a.x + b.x) / 2, 80), size.width - 90);
        const midY = Math.max(28, Math.min(a.y, b.y) - 12);
        return wrapped(
          <>
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={color} strokeWidth={1.5} strokeDasharray="4 3" />
            <circle cx={a.x} cy={a.y} r={3} fill={color} />
            <circle cx={b.x} cy={b.y} r={3} fill={color} />
            <g transform={`translate(${midX - 76}, ${midY})`}>
              <rect width={152} height={38} rx={4} fill="#111821" stroke={color} strokeOpacity={0.5} />
              <text x={7} y={15} fontSize={11} fontFamily="JetBrains Mono, monospace" fill={delta >= 0 ? "#1FCB8A" : "#F0525B"}>
                {fmtSignedPrice(delta, tickSize)} ({pct >= 0 ? "+" : ""}
                {pct.toFixed(2)}%)
              </text>
              <text x={7} y={30} fontSize={10} fontFamily="JetBrains Mono, monospace" fill="#8FA0B3">
                {bars} bars · {elapsed} · {fmtPrice(p0, tickSize)} → {fmtPrice(p1, tickSize)}
              </text>
            </g>
            {handles}
          </>,
        );
      }
    }
  };

  // Draft preview drawing (uses current points + hover point as last anchor)
  const draftDrawing: Drawing | null = (() => {
    if (!draft) return null;
    const pts = hoverPoint ? [...draft.points, hoverPoint] : draft.points;
    if (pts.length < 1) return null;
    return {
      id: "__draft__",
      instrumentId,
      kind: draft.kind,
      points: pts,
      style: { color: "#4C8DFF", dash: "dashed", fillOpacity: 0.08 },
      locked: false,
      visible: true,
      zIndex: 999,
      version: 0,
      createdAt: 0,
      updatedAt: 0,
    };
  })();

  return (
    <div ref={wrapRef} className="relative h-full w-full overflow-hidden">
      <div ref={chartHostRef} className="absolute inset-0" data-testid="chart-host" />
      <svg
        ref={svgRef}
        className="drawing-overlay absolute inset-0 h-full w-full select-none"
        width={size.width}
        height={size.height}
        style={{ pointerEvents: overlayActive ? "auto" : "none", cursor: cursorStyle, zIndex: 10 }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerLeave}
        role="presentation"
        data-testid="chart-overlay"
        data-overlay-version={overlayVersion}
      >
        {/* Transparent capture surface: an SVG only receives pointer events on painted areas, so this rect makes the whole overlay interactive in drawing/edit modes. */}
        <rect x={0} y={0} width={size.width} height={size.height} fill="transparent" pointerEvents={overlayActive ? "all" : "none"} data-testid="overlay-capture" />
        {canvasReady && renderForecastCone()}
        {canvasReady &&
          effectiveDrawings.map((d) => {
            const pts = project(d.points);
            if (pts.some((p) => p == null)) return null;
            return renderFilledDrawing(d, pts as Array<{ x: number; y: number }>, {
              selected: d.id === selectedDrawingId,
              locked: d._locked,
              preview: false,
            });
          })}
        {canvasReady && draftDrawing && (() => {
          const pts = project(draftDrawing.points);
          if (pts.some((p) => p == null)) return null;
          return renderFilledDrawing(draftDrawing, pts as Array<{ x: number; y: number }>, { preview: true, selected: false });
        })()}
        {size.width > 0 && (
          <g pointerEvents="none">
            {editMode && drawingTool === "cursor" && (
              <text x={8} y={16} fontSize={10} fill="#8FA0B3" fontFamily="Inter, sans-serif">
                Drawing edit mode — click a drawing to select; drag anchors; Delete removes; arrows nudge; Esc exits tool.
              </text>
            )}
          </g>
        )}
      </svg>
      {textDraft && (
        <form
          className="absolute left-4 top-4 z-20 flex items-center gap-1.5 rounded border border-accent/60 bg-surface p-1.5 shadow-xl"
          onSubmit={(e) => {
            e.preventDefault();
            const text = textDraft.value.trim();
            if (text) {
              cbRef.current.onCreateDrawing?.({ kind: "text", points: [textDraft.point], style: { text, fontSize: 12, color: "#E6EDF3" } });
            }
            setTextDraft(null);
          }}
        >
          <input
            autoFocus
            value={textDraft.value}
            onChange={(e) => setTextDraft({ ...textDraft, value: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setTextDraft(null);
              }
            }}
            placeholder="Note text…"
            maxLength={240}
            className="w-56 rounded border border-border bg-bg px-2 py-1 text-xs text-text focus:border-accent focus:outline-none"
            aria-label="Text note content"
          />
          <button type="submit" className="rounded bg-accent px-2 py-1 text-xs font-semibold text-[#07111f]">
            Add
          </button>
          <button type="button" className="rounded px-2 py-1 text-xs text-muted hover:text-text" onClick={() => setTextDraft(null)}>
            Cancel
          </button>
        </form>
      )}
    </div>
  );
});
