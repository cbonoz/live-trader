import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUpRight,
  ChartCandlestick,
  ChartLine,
  Grid2x2,
  Layers,
  Lock,
  LockOpen,
  Minus,
  MousePointer2,
  Pencil,
  Redo2,
  RotateCcw,
  Ruler,
  SlidersHorizontal,
  Square,
  Trash,
  TrendingUp,
  Type,
  Undo2,
  Eye,
  EyeOff,
  X,
} from "lucide-react";
import type { Bar, Drawing, DrawingKind, DrawingPoint, DrawingStyle, Forecast, ForecastBundle, Instrument, SessionInfo } from "@livetrader/contracts";
import { INTERVAL_MS } from "@livetrader/contracts";
import type { ChartCrosshairInfo } from "@livetrader/chart";
import { apiGet, apiSend, errorMessage } from "../lib/api";
import { cn, fmtPct, fmtPrice, fmtTime, intervalLabel, tzForInstrument, tzLabelShort } from "../lib/format";
import { marketClient, mergeBars } from "../lib/marketClient";
import { useMarket, useNow } from "../lib/hooks";
import { useInstrumentsMeta } from "../lib/useInstrumentsMeta";
import { useWorkspace, type DrawingTool } from "../state/workspace";
import { ChartCanvas, type ChartCanvasHandle } from "./ChartCanvas";
import { Badge, Button, IconButton, Modal, Spinner } from "./ui";
import { useInstrument } from "./TopBar";

const DRAW_TOOLS: Array<{ id: DrawingTool; label: string; icon: React.ReactNode; hint: string }> = [
  { id: "cursor", label: "Cursor / select", icon: <MousePointer2 size={14} />, hint: "Cursor — pan/zoom the chart" },
  { id: "trendline", label: "Trendline", icon: <TrendingUp size={14} />, hint: "Trendline — click two points" },
  { id: "horizontal", label: "Horizontal line", icon: <Minus size={14} />, hint: "Horizontal line — click a price level" },
  { id: "ray", label: "Ray", icon: <ArrowUpRight size={14} />, hint: "Ray — click two points, extends right" },
  { id: "rectangle", label: "Rectangle", icon: <Square size={14} />, hint: "Rectangle — click two corners" },
  { id: "channel", label: "Parallel channel", icon: <Layers size={14} />, hint: "Parallel channel — click base start/end, then offset" },
  { id: "fib", label: "Fibonacci retracement", icon: <SlidersHorizontal size={14} />, hint: "Fibonacci — click two anchor points" },
  { id: "text", label: "Text note", icon: <Type size={14} />, hint: "Text note — click a point, then type" },
  { id: "measure", label: "Measure", icon: <Ruler size={14} />, hint: "Measure — click two points for Δprice, %, bars, time" },
];

const DRAW_DEFAULT_COLORS: Record<string, string> = {
  trendline: "#4C8DFF",
  horizontal: "#F5A524",
  ray: "#4CC3FF",
  rectangle: "#8B7CFF",
  channel: "#1FCB8A",
  fib: "#F5A524",
  text: "#E6EDF3",
  measure: "#4CC3FF",
};

interface UndoAction {
  label: string;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
}

export interface ChartPanelProps {
  /** For secondary panes in multi-chart mode. */
  secondary?: boolean;
  paneInstrumentId?: string;
  onFocusPane?: () => void;
  onRemovePane?: () => void;
}

export function ChartPanel({ secondary = false, paneInstrumentId, onFocusPane, onRemovePane }: ChartPanelProps) {
  const focusedId = useWorkspace((s) => s.focusedInstrumentId);
  const instrumentId = paneInstrumentId ?? focusedId;
  const interval = useWorkspace((s) => s.interval);
  const layout = useWorkspace((s) => s.layout);
  const colorBlind = useWorkspace((s) => s.colorBlindMode);
  const drawingTool = useWorkspace((s) => s.drawingTool);
  const editMode = useWorkspace((s) => s.drawingEditMode);
  const lockAll = useWorkspace((s) => s.drawingLockAll);
  const hideAll = useWorkspace((s) => s.drawingHideAll);
  const multiChart = useWorkspace((s) => s.multiChart);
  const setInterval = useWorkspace((s) => s.setInterval);
  const setFocused = useWorkspace((s) => s.setFocused);
  const setMultiChart = useWorkspace((s) => s.setMultiChart);
  const setIndicatorManagerOpen = useWorkspace((s) => s.setIndicatorManagerOpen);
  const setLayout = useWorkspace((s) => s.setLayout);
  const setDrawingTool = useWorkspace((s) => s.setDrawingTool);
  const setDrawingEditMode = useWorkspace((s) => s.setDrawingEditMode);
  const setDrawingLockAll = useWorkspace((s) => s.setDrawingLockAll);
  const setDrawingHideAll = useWorkspace((s) => s.setDrawingHideAll);
  const pushToast = useWorkspace((s) => s.pushToast);

  const canvasRef = useRef<ChartCanvasHandle>(null);
  const queryClient = useQueryClient();
  const instrumentQ = useInstrument(instrumentId);
  const inst: Instrument | undefined = instrumentQ.data?.instrument;
  const tz = tzForInstrument(inst);
  const tzLab = tzLabelShort(inst);
  const tick = inst?.tickSize ?? 0.01;

  const liveSession = useMarket((s) => s.sessions[instrumentId]);
  const session: SessionInfo | undefined = liveSession ?? instrumentQ.data?.session;
  const isOpenForCone = !secondary && session != null && (session.phase === "open" || session.phase === "24/7") && !session.stale;

  const [crosshair, setCrosshair] = useState<ChartCrosshairInfo | null>(null);
  const [scrolledBack, setScrolledBack] = useState(false);
  const [loading, setLoading] = useState(!secondary);
  const [resyncing, setResyncing] = useState(false);
  const loadedRef = useRef(false);
  const refetchingRef = useRef(false);
  const bufferRef = useRef<Array<{ type: "bar_update" | "bar_close" | "bar_correction"; bar: Bar }>>([]);
  const [lastUpdateAt, setLastUpdateAt] = useState<number | null>(null);
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [selectedDrawingId, setSelectedDrawingId] = useState<string | null>(null);
  const [undoStack, setUndoStack] = useState<UndoAction[]>([]);
  const [redoStack, setRedoStack] = useState<UndoAction[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);
  const [toolMenuOpen, setToolMenuOpen] = useState(false);
  const connection = useMarket((s) => s.connection);
  const resyncNotice = useMarket((s) => s.resyncNotice);

  /* ----------------------------- queries ----------------------------- */

  const barsQ = useQuery<Bar[]>({
    queryKey: ["bars", instrumentId, interval, "live"],
    queryFn: () => apiGet<Bar[]>(`/api/v1/bars/${encodeURIComponent(instrumentId)}?interval=${interval}&limit=1000`),
    enabled: secondary ? Boolean(paneInstrumentId) : true,
    staleTime: secondary ? 0 : Infinity,
    refetchInterval: secondary ? 1000 : false,
  });

  const forecastEnabled = !secondary && (interval === "1m" || interval === "5m");
  const forecastQ = useQuery<ForecastBundle>({
    queryKey: ["forecast", instrumentId, interval],
    queryFn: () => apiGet<ForecastBundle>(`/api/v1/forecast/${encodeURIComponent(instrumentId)}?interval=${interval}`),
    enabled: forecastEnabled,
    refetchInterval: forecastEnabled ? 15_000 : false,
    staleTime: 3000,
  });

  const drawingsQ = useQuery<Drawing[]>({
    queryKey: ["drawings", instrumentId],
    queryFn: () => apiGet<Drawing[]>(`/api/v1/drawings?instrumentId=${encodeURIComponent(instrumentId)}`),
    enabled: !secondary,
  });

  useEffect(() => {
    if (drawingsQ.dataUpdatedAt && drawingsQ.data) setDrawings(drawingsQ.data);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawingsQ.dataUpdatedAt]);

  /* --------------------------- bars: initial + live --------------------------- */

  // Load / merge REST bars into the chart
  useEffect(() => {
    if (!barsQ.data) return;
    if (secondary) {
      canvasRef.current?.setBars(barsQ.data);
      return;
    }
    refetchingRef.current = false;
    setResyncing(false);
    const merged = mergeBars(barsQ.data, bufferRef.current);
    bufferRef.current = [];
    canvasRef.current?.setBars(merged);
    loadedRef.current = true;
    setLoading(false);
    setLastUpdateAt(Date.now());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [barsQ.dataUpdatedAt, secondary]);

  const resync = useCallback(async () => {
    if (secondary || refetchingRef.current) return;
    refetchingRef.current = true;
    setResyncing(true);
    bufferRef.current = [];
    try {
      const fresh = await apiGet<Bar[]>(`/api/v1/bars/${encodeURIComponent(instrumentId)}?interval=${interval}&limit=1000`);
      const merged = mergeBars(fresh, bufferRef.current);
      bufferRef.current = [];
      canvasRef.current?.setBars(merged);
      queryClient.setQueryData(["bars", instrumentId, interval, "live"], fresh);
      loadedRef.current = true;
    } catch (e) {
      pushToast({ kind: "warning", title: "Resync failed", message: errorMessage(e) });
    } finally {
      refetchingRef.current = false;
      setResyncing(false);
    }
  }, [instrumentId, interval, queryClient, pushToast, secondary]);

  useEffect(() => {
    if (secondary) return;
    const offUpdate = marketClient.on("bar_update", (d: { instrumentId: string; interval: string; bar: Bar }) => {
      if (d.instrumentId !== instrumentId || d.interval !== interval) return;
      if (!loadedRef.current || refetchingRef.current) {
        bufferRef.current.push({ type: "bar_update", bar: d.bar });
        return;
      }
      canvasRef.current?.updateBar(d.bar);
      setLastUpdateAt(Date.now());
    });
    const offClose = marketClient.on("bar_close", (d: { instrumentId: string; interval: string; bar: Bar }) => {
      if (d.instrumentId !== instrumentId || d.interval !== interval) return;
      if (!loadedRef.current || refetchingRef.current) {
        bufferRef.current.push({ type: "bar_close", bar: d.bar });
        return;
      }
      canvasRef.current?.updateBar({ ...d.bar, isClosed: true });
      setLastUpdateAt(Date.now());
    });
    const offCorrection = marketClient.on("bar_correction", (d: { instrumentId: string; interval: string; bar: Bar }) => {
      if (d.instrumentId !== instrumentId) return;
      if (d.interval !== interval && interval !== "1m") return;
      if (!loadedRef.current || refetchingRef.current) {
        bufferRef.current.push({ type: "bar_correction", bar: d.bar });
        return;
      }
      canvasRef.current?.updateBar({ ...d.bar, isClosed: true });
    });
    const offReconnected = marketClient.on("reconnected", () => {
      void resync();
    });
    const offResync = marketClient.on("resync", (d: { instrumentId: string }) => {
      if (d.instrumentId === instrumentId) void resync();
      else void resync();
    });
    return () => {
      offUpdate();
      offClose();
      offCorrection();
      offReconnected();
      offResync();
    };
  }, [instrumentId, interval, resync, secondary]);

  // On reconnect, also trigger a forecast refresh.
  const connectionRef = useRef(connection);
  useEffect(() => {
    if (connectionRef.current !== "connected" && connection === "connected") {
      if (forecastEnabled) void forecastQ.refetch();
    }
    connectionRef.current = connection;
  }, [connection, forecastEnabled, forecastQ]);

  // Reset state when symbol/interval changes (App also remounts on key, but secondary panes reuse)
  useEffect(() => {
    loadedRef.current = false;
    bufferRef.current = [];
    setLoading(!secondary);
    setScrolledBack(false);
    setCrosshair(null);
    setSelectedDrawingId(null);
    setUndoStack([]);
    setRedoStack([]);
  }, [instrumentId, interval, secondary]);

  /* ------------------------------ forecast cone ------------------------------ */

  const coneForecast: Forecast | null = useMemo(() => {
    if (!forecastEnabled || !isOpenForCone || !forecastQ.data) return null;
    const ok = forecastQ.data.forecasts.filter((f) => f.status === "ok" && f.anchorPrice != null && f.quantiles != null);
    if (!ok.length) return null;
    return [...ok].sort((a, b) => b.horizonMinutes - a.horizonMinutes)[0] ?? null;
  }, [forecastQ.data, forecastEnabled, isOpenForCone]);

  /* ------------------------------ drawings CRUD ------------------------------ */

  const pushUndo = (action: UndoAction) => {
    setUndoStack((prev) => [...prev.slice(-49), action]);
    setRedoStack([]);
  };

  const styleWithDefaults = (kind: DrawingKind, style?: DrawingStyle): DrawingStyle => ({
    color: DRAW_DEFAULT_COLORS[kind] ?? "#4C8DFF",
    width: 1.5,
    fillOpacity: 0.12,
    ...(style ?? {}),
  });

  const createDrawing = useCallback(
    async (input: { kind: DrawingKind; points: DrawingPoint[]; style?: DrawingStyle }) => {
      const style = styleWithDefaults(input.kind, input.style);
      try {
        const created = await apiSend<Drawing>("POST", "/api/v1/drawings", { instrumentId, kind: input.kind, points: input.points, style });
        setDrawings((prev) => [...prev, created]);
        setSelectedDrawingId(created.id);
        let current = created;
        pushUndo({
          label: `Add ${input.kind}`,
          undo: async () => {
            await apiSend("DELETE", `/api/v1/drawings/${current.id}`);
            setDrawings((prev) => prev.filter((d) => d.id !== current.id));
            setSelectedDrawingId((sel) => (sel === current.id ? null : sel));
          },
          redo: async () => {
            const next = await apiSend<Drawing>("POST", "/api/v1/drawings", { instrumentId, kind: current.kind, points: current.points, style: current.style });
            current = next;
            setDrawings((prev) => [...prev, next]);
            setSelectedDrawingId(next.id);
          },
        });
      } catch (e) {
        pushToast({ kind: "error", title: "Could not save drawing", message: errorMessage(e) });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [instrumentId],
  );

  const patchDrawing = useCallback(
    async (id: string, patch: { points?: DrawingPoint[]; style?: DrawingStyle; locked?: boolean; visible?: boolean }, opts?: { recordUndo?: boolean; undoLabel?: string }) => {
      const cur = drawings.find((d) => d.id === id);
      if (!cur) return;
      const before = { points: cur.points, style: cur.style, locked: cur.locked, visible: cur.visible, version: cur.version };
      // Optimistic update
      setDrawings((prev) => prev.map((d) => (d.id === id ? { ...d, ...patch, version: d.version + 1 } : d)));
      try {
        const saved = await apiSend<Drawing>("PATCH", `/api/v1/drawings/${id}`, { ...patch, version: cur.version });
        setDrawings((prev) => prev.map((d) => (d.id === id ? saved : d)));
        if (opts?.recordUndo !== false) {
          let version = saved.version;
          pushUndo({
            label: opts?.undoLabel ?? "Edit drawing",
            undo: async () => {
              const res = await apiSend<Drawing>("PATCH", `/api/v1/drawings/${id}`, { points: before.points, style: before.style, locked: before.locked, visible: before.visible, version });
              version = res.version;
              setDrawings((prev) => prev.map((d) => (d.id === id ? res : d)));
            },
            redo: async () => {
              const res = await apiSend<Drawing>("PATCH", `/api/v1/drawings/${id}`, { ...patch, version });
              version = res.version;
              setDrawings((prev) => prev.map((d) => (d.id === id ? res : d)));
            },
          });
        }
      } catch (e) {
        setDrawings((prev) => prev.map((d) => (d.id === id ? cur : d)));
        pushToast({ kind: "error", title: "Could not update drawing", message: errorMessage(e) });
        void drawingsQ.refetch();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drawings, drawingsQ],
  );

  const updateDrawingPoints = useCallback(
    (id: string, points: DrawingPoint[]) => {
      const cur = drawings.find((d) => d.id === id);
      if (!cur || cur.locked || lockAll) return;
      void patchDrawing(id, { points }, { undoLabel: "Move drawing" });
    },
    [drawings, lockAll, patchDrawing],
  );

  const deleteDrawing = useCallback(
    async (id: string) => {
      const cur = drawings.find((d) => d.id === id);
      if (!cur) return;
      setDrawings((prev) => prev.filter((d) => d.id !== id));
      setSelectedDrawingId((sel) => (sel === id ? null : sel));
      try {
        await apiSend("DELETE", `/api/v1/drawings/${id}`);
        let current = cur;
        pushUndo({
          label: `Delete ${cur.kind}`,
          undo: async () => {
            const recreated = await apiSend<Drawing>("POST", "/api/v1/drawings", { instrumentId, kind: current.kind, points: current.points, style: current.style });
            current = recreated;
            setDrawings((prev) => [...prev, recreated]);
            setSelectedDrawingId(recreated.id);
          },
          redo: async () => {
            await apiSend("DELETE", `/api/v1/drawings/${current.id}`);
            setDrawings((prev) => prev.filter((d) => d.id !== current.id));
          },
        });
      } catch (e) {
        setDrawings((prev) => [...prev, cur]);
        pushToast({ kind: "error", title: "Could not delete drawing", message: errorMessage(e) });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [drawings, instrumentId],
  );

  const undo = async () => {
    const action = undoStack[undoStack.length - 1];
    if (!action) return;
    setUndoStack((prev) => prev.slice(0, -1));
    try {
      await action.undo();
      setRedoStack((prev) => [...prev, action]);
    } catch (e) {
      pushToast({ kind: "error", title: "Undo failed", message: errorMessage(e) });
      void drawingsQ.refetch();
    }
  };

  const redo = async () => {
    const action = redoStack[redoStack.length - 1];
    if (!action) return;
    setRedoStack((prev) => prev.slice(0, -1));
    try {
      await action.redo();
      setUndoStack((prev) => [...prev, action]);
    } catch (e) {
      pushToast({ kind: "error", title: "Redo failed", message: errorMessage(e) });
    }
  };

  const clearAllDrawings = async () => {
    const all = [...drawings];
    setDrawings([]);
    setSelectedDrawingId(null);
    setConfirmClear(false);
    try {
      for (const d of all) await apiSend("DELETE", `/api/v1/drawings/${d.id}`);
      pushToast({ kind: "info", title: "All drawings cleared" });
    } catch (e) {
      pushToast({ kind: "error", title: "Clear failed", message: errorMessage(e) });
      void drawingsQ.refetch();
    }
  };

  const selectedDrawing = drawings.find((d) => d.id === selectedDrawingId) ?? null;

  // Reset selected drawing when its tool changes away from cursor.
  useEffect(() => {
    if (drawingTool !== "cursor") setSelectedDrawingId(null);
  }, [drawingTool]);

  const onCrosshair = useCallback((info: ChartCrosshairInfo | null) => setCrosshair(info), []);
  const onScrolledBack = useCallback((back: boolean) => setScrolledBack(back), []);

  useEffect(() => {
    if (secondary) return;
    const onGoLatest = () => canvasRef.current?.goToLatest();
    window.addEventListener("lt-go-latest", onGoLatest);
    return () => window.removeEventListener("lt-go-latest", onGoLatest);
  }, [secondary]);

  // Persist selected marker crosshair up for StatusStrip via custom event? StatusStrip subscribes to canvas via window event (simple decoupled).
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("lt-crosshair", { detail: crosshair }));
  }, [crosshair]);

  const visibleBars = barsQ.data?.length ?? 0;
  const showToolbar = !secondary;
  const effectiveInterval = interval;
  const now = useNow(1000);
  const nextUpdate = forecastQ.data?.nextUpdateAt ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {showToolbar ? (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-surface px-2 py-1.5" role="toolbar" aria-label="Chart toolbar">
          <div className="flex items-center rounded border border-border bg-bg p-0.5" role="group" aria-label="Timeframe">
            {(["1m", "5m", "15m", "1h", "1d"] as const).map((iv) => (
              <button
                key={iv}
                type="button"
                onClick={() => setInterval(iv)}
                aria-pressed={interval === iv}
                title={`${iv} timeframe (${["1m", "5m", "15m", "1h", "1d"].indexOf(iv) + 1})`}
                className={cn("mono rounded px-2 py-1 text-[11px] font-semibold transition-colors", interval === iv ? "bg-accent/25 text-accent" : "text-muted hover:text-text")}
                data-testid={`tf-${iv}`}
              >
                {intervalLabel(iv)}
              </button>
            ))}
          </div>
          <IconButton label={layout.chartType === "candles" ? "Switch to line chart" : "Switch to candlestick chart"} onClick={() => setLayout({ chartType: layout.chartType === "candles" ? "line" : "candles" })} data-testid="chart-type-toggle">
            {layout.chartType === "candles" ? <ChartCandlestick size={15} /> : <ChartLine size={15} />}
          </IconButton>
          <button
            type="button"
            onClick={() => setLayout({ logScale: !layout.logScale })}
            className={cn("rounded border px-1.5 py-1 text-[11px] font-medium", layout.logScale ? "border-accent/50 bg-accent/15 text-accent" : "border-border bg-raised text-muted hover:text-text")}
            title="Toggle logarithmic price scale"
            aria-pressed={layout.logScale}
          >
            log
          </button>
          <span className="mx-0.5 h-5 w-px bg-border" aria-hidden="true" />
          <Button size="sm" variant="secondary" onClick={() => setIndicatorManagerOpen(true)} title="Manage indicators & presets" data-testid="open-indicators">
            <SlidersHorizontal size={13} /> Indicators
          </Button>

          <span className="mx-0.5 h-5 w-px bg-border" aria-hidden="true" />
          <div className="relative">
            <Button size="sm" variant={drawingTool !== "cursor" ? "primary" : "secondary"} onClick={() => setToolMenuOpen((v) => !v)} aria-haspopup="menu" aria-expanded={toolMenuOpen} title="Drawing tools" data-testid="draw-menu">
              <Pencil size={13} /> Draw
            </Button>
            {toolMenuOpen && (
              <div className="absolute left-0 top-full z-30 mt-1 w-64 rounded-md border border-border bg-surface p-1.5 shadow-xl" role="menu">
                {DRAW_TOOLS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setDrawingTool(t.id);
                      if (t.id === "cursor") setDrawingEditMode(editMode || false);
                      setToolMenuOpen(false);
                    }}
                    className={cn("flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs", drawingTool === t.id ? "bg-accent/15 text-accent" : "text-text hover:bg-raised")}
                    title={t.hint}
                    data-testid={`draw-tool-${t.id}`}
                  >
                    {t.icon}
                    <span>{t.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
          <IconButton
            label={editMode ? "Drawing edit mode on — click to disable" : "Edit drawings (select, drag anchors, delete)"}
            active={editMode}
            onClick={() => {
              if (!editMode) setDrawingTool("cursor");
              setDrawingEditMode(!editMode);
            }}
            data-testid="draw-edit-toggle"
          >
            <MousePointer2 size={14} />
          </IconButton>
          {drawingTool !== "cursor" && (
            <span className="hidden rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-[10px] text-accent lg:inline">
              {DRAW_TOOLS.find((t) => t.id === drawingTool)?.hint} · Esc to cancel
            </span>
          )}
          <IconButton label="Undo drawing action" onClick={() => void undo()} disabled={undoStack.length === 0} data-testid="draw-undo">
            <Undo2 size={14} />
          </IconButton>
          <IconButton label="Redo drawing action" onClick={() => void redo()} disabled={redoStack.length === 0} data-testid="draw-redo">
            <Redo2 size={14} />
          </IconButton>
          <IconButton label="Delete selected drawing (Delete)" onClick={() => selectedDrawing && void deleteDrawing(selectedDrawing.id)} disabled={!selectedDrawing || selectedDrawing.locked || lockAll} data-testid="draw-delete">
            <Trash size={14} />
          </IconButton>
          <IconButton label="Clear all drawings (asks to confirm)" onClick={() => setConfirmClear(true)} disabled={drawings.length === 0}>
            <RotateCcw size={14} />
          </IconButton>
          <IconButton label={lockAll ? "Unlock all drawings" : "Lock all drawings"} active={lockAll} onClick={() => setDrawingLockAll(!lockAll)}>
            {lockAll ? <Lock size={14} /> : <LockOpen size={14} />}
          </IconButton>
          <IconButton label={hideAll ? "Show all drawings" : "Hide all drawings"} active={hideAll} onClick={() => setDrawingHideAll(!hideAll)}>
            {hideAll ? <EyeOff size={14} /> : <Eye size={14} />}
          </IconButton>
          <span className="mx-0.5 h-5 w-px bg-border" aria-hidden="true" />
          <IconButton label={layout.showForecastCone ? "Hide forecast cone on chart (F)" : "Show forecast cone on chart (F)"} active={layout.showForecastCone} onClick={() => setLayout({ showForecastCone: !layout.showForecastCone })} data-testid="cone-toggle" title="Toggle forecast cone (F)">
            <Layers size={14} />
          </IconButton>
          <IconButton label={multiChart ? "Exit multi-chart layout" : "Multi-chart layout (up to 4 panes)"} active={multiChart} onClick={() => setMultiChart(!multiChart)} title="Multi-chart mode" data-testid="multi-chart-toggle">
            <Grid2x2 size={14} />
          </IconButton>
          {scrolledBack && (
            <Button size="sm" variant="primary" className="ml-auto" onClick={() => canvasRef.current?.goToLatest()} data-testid="go-latest">
              Jump to latest (G)
            </Button>
          )}
          {!scrolledBack && <span className="ml-auto hidden text-[10px] text-muted lg:inline">{visibleBars} bars · {intervalLabel(effectiveInterval)} · {session?.phase === "open" || session?.phase === "24/7" ? "forming" : "final"}</span>}
        </div>
      ) : null}

      {/* Selected drawing style toolbar */}
      {showToolbar && selectedDrawing && (
        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-raised/60 px-2.5 py-1 text-[11px] text-muted" data-testid="selected-drawing-toolbar">
          <span className="font-medium text-text">{selectedDrawing.kind}</span>
          <div className="flex items-center gap-1" role="group" aria-label="Drawing color">
            {["#4C8DFF", "#F5A524", "#1FCB8A", "#F0525B", "#8B7CFF", "#4CC3FF", "#E6EDF3"].map((c) => (
              <button
                key={c}
                type="button"
                aria-label={`Color ${c}`}
                disabled={selectedDrawing.locked || lockAll}
                onClick={() => void patchDrawing(selectedDrawing.id, { style: { ...selectedDrawing.style, color: c } }, { undoLabel: "Change drawing color" })}
                className={cn("h-4 w-4 rounded-full border", (selectedDrawing.style.color ?? "#4C8DFF") === c ? "border-white" : "border-transparent opacity-80 hover:opacity-100")}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
          <label className="flex items-center gap-1">
            width
            <select
              className="rounded border border-border bg-bg px-1 py-0.5 text-[11px]"
              value={String(selectedDrawing.style.width ?? 1.5)}
              disabled={selectedDrawing.locked || lockAll}
              onChange={(e) => void patchDrawing(selectedDrawing.id, { style: { ...selectedDrawing.style, width: Number(e.target.value) } }, { undoLabel: "Change drawing width" })}
            >
              {["1", "1.5", "2", "3", "4"].map((w) => (
                <option key={w} value={w}>
                  {w}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1">
            style
            <select
              className="rounded border border-border bg-bg px-1 py-0.5 text-[11px]"
              value={selectedDrawing.style.dash ?? "solid"}
              disabled={selectedDrawing.locked || lockAll}
              onChange={(e) => void patchDrawing(selectedDrawing.id, { style: { ...selectedDrawing.style, dash: e.target.value as DrawingStyle["dash"] } }, { undoLabel: "Change drawing style" })}
            >
              <option value="solid">solid</option>
              <option value="dashed">dashed</option>
              <option value="dotted">dotted</option>
            </select>
          </label>
          {selectedDrawing.kind === "fib" && (
            <Button size="sm" variant="ghost" disabled={selectedDrawing.locked || lockAll} onClick={() => void patchDrawing(selectedDrawing.id, { style: { ...selectedDrawing.style, reversed: !selectedDrawing.style.reversed } }, { undoLabel: "Reverse fib" })}>
              {selectedDrawing.style.reversed ? "Unreverse fib" : "Reverse fib"}
            </Button>
          )}
          <Button size="sm" variant="ghost" disabled={selectedDrawing.locked || lockAll} onClick={() => void patchDrawing(selectedDrawing.id, { locked: !selectedDrawing.locked }, { undoLabel: "Toggle lock" })}>
            {selectedDrawing.locked ? <Lock size={12} /> : <LockOpen size={12} />} {selectedDrawing.locked ? "Unlock" : "Lock"}
          </Button>
          <Button size="sm" variant="ghost" disabled={selectedDrawing.locked || lockAll} onClick={() => void deleteDrawing(selectedDrawing.id)}>
            <Trash size={12} /> Delete
          </Button>
        </div>
      )}

      {secondary && (
        <div className="flex items-center gap-2 border-b border-border bg-surface px-2.5 py-1 text-xs">
          <button type="button" className="mono font-semibold text-text hover:text-accent" onClick={onFocusPane} title="Focus this pane for real-time streaming">
            {inst?.symbol ?? instrumentId.split(":")[1]}
          </button>
          <span className="truncate text-[11px] text-muted">{inst?.name}</span>
          {onRemovePane && (
            <IconButton label="Remove pane" onClick={onRemovePane} className="ml-auto h-5 w-5">
              <X size={12} />
            </IconButton>
          )}
        </div>
      )}

      <div className="relative min-h-0 flex-1 bg-bg" data-testid="chart-wrapper">
        <ChartCanvas
          ref={canvasRef}
          instrumentId={instrumentId}
          interval={interval}
          timezone={tz}
          tickSize={tick}
          configs={layout.indicators}
          showVolume={layout.showVolume}
          logScale={layout.logScale}
          chartType={layout.chartType}
          colorBlind={colorBlind}
          showCone={layout.showForecastCone}
          forecast={secondary ? null : coneForecast}
          onCrosshair={onCrosshair}
          onScrolledBackChange={onScrolledBack}
          drawings={secondary ? [] : drawings}
          selectedDrawingId={secondary ? null : selectedDrawingId}
          drawingTool={secondary ? "cursor" : drawingTool}
          editMode={secondary ? false : editMode}
          lockAll={lockAll}
          hideAll={hideAll}
          onCreateDrawing={secondary ? undefined : createDrawing}
          onUpdateDrawingPoints={secondary ? undefined : updateDrawingPoints}
          onSelectDrawing={secondary ? undefined : setSelectedDrawingId}
          onDeleteDrawing={secondary ? undefined : deleteDrawing}
        />
        {showToolbar && (loading || barsQ.isLoading) && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-bg/55">
            <div className="flex items-center gap-2 rounded border border-border bg-surface px-3 py-2 text-xs text-muted">
              <Spinner /> Loading history & warming indicators…
            </div>
          </div>
        )}
        {barsQ.isError && (
          <div className="absolute inset-0 flex items-center justify-center bg-bg/80 p-4">
            <div className="max-w-sm rounded border border-down/40 bg-surface p-4 text-center text-xs">
              <div className="mb-1 font-semibold text-down">Could not load bars</div>
              <div className="mb-3 text-muted">{errorMessage(barsQ.error)}</div>
              <Button size="sm" onClick={() => void barsQ.refetch()}>
                Retry
              </Button>
            </div>
          </div>
        )}
        {showToolbar && connection !== "connected" && !loading && (
          <div className="absolute inset-x-0 top-2 mx-auto w-fit rounded border border-warning/40 bg-surface/95 px-3 py-1 text-[11px] text-warning shadow-lg" role="status" data-testid="reconnecting-banner">
            {connection === "reconnecting" || connection === "connecting" ? "Reconnecting… showing last known chart; will reconcile via REST" : "Disconnected — showing last known chart"}
          </div>
        )}
        {showToolbar && (resyncing || resyncNotice) && (
          <div className="absolute inset-x-0 top-10 mx-auto w-fit rounded border border-accent/40 bg-surface/95 px-3 py-1 text-[11px] text-accent shadow-lg" role="status" data-testid="resync-banner">
            {resyncing ? "Resyncing bars from REST…" : resyncNotice}
          </div>
        )}
        {showToolbar && forecastEnabled && forecastQ.data && !isOpenForCone && session && (
          <div className="pointer-events-none absolute bottom-2 left-2 max-w-xs rounded border border-border bg-surface/90 px-2 py-1 text-[10px] text-muted" data-testid="chart-closed-note">
            {session.stale ? "Data stale — forecast cone hidden until fresh data resumes." : "Market closed — no active forecast cone. Replay remains available."}
          </div>
        )}
        {showToolbar && forecastEnabled && nextUpdate != null && isOpenForCone && (
          <div className="pointer-events-none absolute right-2 top-2 rounded border border-border bg-surface/85 px-2 py-0.5 text-[10px] text-muted">
            next forecast {nextUpdate > now ? `in ${Math.max(0, Math.round((nextUpdate - now) / 1000))}s` : "updating…"}
          </div>
        )}
      </div>

      <Modal
        open={confirmClear}
        onClose={() => setConfirmClear(false)}
        title="Clear all drawings?"
        subtitle={`This removes ${drawings.length} drawing${drawings.length === 1 ? "" : "s"} for ${inst?.symbol ?? instrumentId.split(":")[1]}. This cannot be undone as a group.`}
        width="max-w-md"
        footer={
          <div className="flex justify-end gap-2">
            <Button onClick={() => setConfirmClear(false)}>Cancel</Button>
            <Button variant="danger" onClick={() => void clearAllDrawings()} data-testid="confirm-clear-drawings">
              Clear all
            </Button>
          </div>
        }
      >
        <p className="text-xs text-muted">Drawings are saved server-side for this instrument and remain anchored to time and price across zoom and timeframe switches.</p>
      </Modal>
    </div>
  );
}

export function MultiChartGrid() {
  const panes = useWorkspace((s) => s.multiChartPanes);
  const setPanes = useWorkspace((s) => s.setMultiChartPanes);
  const focused = useWorkspace((s) => s.focusedInstrumentId);
  const setFocused = useWorkspace((s) => s.setFocused);
  const openPalette = useWorkspace((s) => s.openPalette);
  // focused symbol first, secondary panes use the others from multiChartPanes
  const focusedFirst = [focused, ...panes.filter((p) => p !== focused)].slice(0, 4);
  const visiblePanes = focusedFirst;
  const cols = visiblePanes.length <= 1 ? "grid-cols-1" : "grid-cols-2";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-border bg-surface px-2 py-1 text-[11px] text-muted">
        <span className="font-semibold uppercase tracking-wide">Multi-chart</span>
        <span>focused pane streams live; secondary panes refresh ~1 Hz via REST (no extra full subscriptions)</span>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => openPalette("focus")}>
          Change focus
        </Button>
      </div>
      <div className={cn("grid min-h-0 flex-1 auto-rows-fr gap-px bg-border", cols)}>
        {visiblePanes.map((id, idx) => (
          <div key={id} className={cn("min-h-0 bg-bg", idx === 0 ? "" : "")} onClick={idx === 0 ? undefined : () => setFocused(id)}>
            {idx === 0 ? (
              <ChartPanel secondary={false} />
            ) : (
              <ChartPanel
                secondary
                paneInstrumentId={id}
                onFocusPane={() => setFocused(id)}
                onRemovePane={() => setPanes(visiblePanes.filter((p) => p !== id))}
              />
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
