import { create } from "zustand";
import { persist } from "zustand/middleware";
import { DEFAULT_INDICATOR_CONFIGS, makeIndicatorConfig } from "@livetrader/indicators";
import type { DrawingKind, IndicatorConfig, Interval, Layout } from "@livetrader/contracts";

export type RightTab = "forecast" | "analysis" | "technicals" | "recap" | "whatif";
export type DrawingTool = "cursor" | DrawingKind;
export type SortMode = "manual" | "changePct" | "relativeVolume";

export interface WorkspaceLayout {
  name: string;
  indicators: IndicatorConfig[];
  chartType: "candles" | "line";
  showVolume: boolean;
  showForecastCone: boolean;
  logScale: boolean;
}

export const DEFAULT_LAYOUT: WorkspaceLayout = {
  name: "Intraday Active",
  indicators: DEFAULT_INDICATOR_CONFIGS,
  chartType: "candles",
  showVolume: true,
  showForecastCone: true,
  logScale: false,
};

export interface ReplaySetup {
  instrumentId: string;
  date: string;
  interval: "1m" | "5m";
  session: "regular" | "extended" | "all";
}

interface WorkspaceState {
  focusedInstrumentId: string;
  interval: Interval;
  mode: "live" | "replay";
  rightTab: RightTab;
  watchlist: string[];
  watchlistSort: SortMode;
  layout: WorkspaceLayout;
  colorBlindMode: boolean;
  firstRunAck: boolean;
  // UI overlays
  paletteOpen: boolean;
  paletteMode: "focus" | "watchlistAdd";
  indicatorManagerOpen: boolean;
  settingsOpen: boolean;
  settingsTab: "licenses" | "shortcuts" | "about";
  alertsOpen: boolean;
  modelCardOpen: boolean;
  rightRailOpen: boolean;
  multiChart: boolean;
  multiChartPanes: string[];
  drawingTool: DrawingTool;
  drawingLockAll: boolean;
  drawingHideAll: boolean;
  drawingEditMode: boolean;
  unreadAlerts: number;
  toasts: Array<{ id: string; kind: "info" | "success" | "error" | "warning"; title: string; message?: string }>;
  resyncNotice: string | null;
  replaySetup: ReplaySetup | null;
  // actions
  setFocused: (id: string) => void;
  setInterval: (i: Interval) => void;
  setMode: (m: "live" | "replay") => void;
  setRightTab: (t: RightTab) => void;
  setWatchlist: (ids: string[]) => void;
  addToWatchlist: (id: string) => void;
  removeFromWatchlist: (id: string) => void;
  setWatchlistSort: (s: SortMode) => void;
  setLayout: (patch: Partial<WorkspaceLayout>) => void;
  setIndicators: (indicators: IndicatorConfig[]) => void;
  applyPreset: (name: string) => void;
  toggleColorBlind: () => void;
  ackFirstRun: () => void;
  openPalette: (mode?: "focus" | "watchlistAdd") => void;
  closePalette: () => void;
  setIndicatorManagerOpen: (open: boolean) => void;
  openSettings: (tab?: "licenses" | "shortcuts" | "about") => void;
  closeSettings: () => void;
  setAlertsOpen: (open: boolean) => void;
  setModelCardOpen: (open: boolean) => void;
  setRightRailOpen: (open: boolean) => void;
  setMultiChart: (on: boolean) => void;
  setMultiChartPanes: (panes: string[]) => void;
  setDrawingTool: (tool: DrawingTool) => void;
  setDrawingLockAll: (v: boolean) => void;
  setDrawingHideAll: (v: boolean) => void;
  setDrawingEditMode: (v: boolean) => void;
  pushToast: (t: { kind: "info" | "success" | "error" | "warning"; title: string; message?: string }) => void;
  dismissToast: (id: string) => void;
  setUnreadAlerts: (n: number | ((n: number) => number)) => void;
  setResyncNotice: (msg: string | null) => void;
  setReplaySetup: (s: ReplaySetup | null) => void;
}

const PRESET_NAMES: Record<string, IndicatorConfig[]> = {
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

export const PRESET_LIST: Array<{ id: string; label: string }> = [
  { id: "intraday_active", label: "Intraday Active" },
  { id: "trend", label: "Trend" },
  { id: "momentum", label: "Momentum" },
  { id: "volatility", label: "Volatility" },
  { id: "minimal", label: "Minimal" },
  { id: "clean", label: "Clean" },
];

export const useWorkspace = create<WorkspaceState>()(
  persist(
    (set, get) => ({
      focusedInstrumentId: "us_equity:SPY",
      interval: "1m",
      mode: "live",
      rightTab: "forecast",
      watchlist: ["us_equity:SPY", "us_equity:QQQ", "crypto_spot:BTC-USD"],
      watchlistSort: "manual",
      layout: DEFAULT_LAYOUT,
      colorBlindMode: false,
      firstRunAck: false,
      paletteOpen: false,
      paletteMode: "focus",
      indicatorManagerOpen: false,
      settingsOpen: false,
      settingsTab: "licenses",
      alertsOpen: false,
      modelCardOpen: false,
      rightRailOpen: true,
      multiChart: false,
      multiChartPanes: ["us_equity:SPY", "us_equity:QQQ", "crypto_spot:BTC-USD"],
      drawingTool: "cursor",
      drawingLockAll: false,
      drawingHideAll: false,
      drawingEditMode: false,
      unreadAlerts: 0,
      toasts: [],
      resyncNotice: null,
      replaySetup: null,

      setFocused: (id) => set({ focusedInstrumentId: id }),
      setInterval: (interval) => set({ interval }),
      setMode: (mode) =>
        set((s) => ({
          mode,
          rightTab: mode === "replay" ? "recap" : s.rightTab === "recap" || s.rightTab === "whatif" || (s.rightTab as string) === "paper" ? "forecast" : s.rightTab,
          drawingTool: "cursor",
        })),
      setRightTab: (rightTab) => set({ rightTab }),
      setWatchlist: (watchlist) => set({ watchlist }),
      addToWatchlist: (id) => {
        const cur = get().watchlist;
        if (cur.includes(id) || cur.length >= 50) return;
        set({ watchlist: [...cur, id] });
      },
      removeFromWatchlist: (id) => set((s) => ({ watchlist: s.watchlist.filter((w) => w !== id) })),
      setWatchlistSort: (watchlistSort) => set({ watchlistSort }),
      setLayout: (patch) => set((s) => ({ layout: { ...s.layout, ...patch } })),
      setIndicators: (indicators) => set((s) => ({ layout: { ...s.layout, indicators } })),
      applyPreset: (name) => {
        const indicators = PRESET_NAMES[name];
        if (!indicators) return;
        set((s) => ({
          layout: {
            ...s.layout,
            name: name.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
            indicators,
            showVolume: indicators.some((i) => i.indicatorId === "volume"),
          },
        }));
      },
      toggleColorBlind: () => set((s) => ({ colorBlindMode: !s.colorBlindMode })),
      ackFirstRun: () => set({ firstRunAck: true }),
      openPalette: (mode = "focus") => set({ paletteOpen: true, paletteMode: mode }),
      closePalette: () => set({ paletteOpen: false }),
      setIndicatorManagerOpen: (indicatorManagerOpen) => set({ indicatorManagerOpen }),
      openSettings: (tab = "licenses") => set({ settingsOpen: true, settingsTab: tab }),
      closeSettings: () => set({ settingsOpen: false }),
      setAlertsOpen: (alertsOpen) => set({ alertsOpen }),
      setModelCardOpen: (modelCardOpen) => set({ modelCardOpen }),
      setRightRailOpen: (rightRailOpen) => set({ rightRailOpen }),
      setMultiChart: (multiChart) => set({ multiChart }),
      setMultiChartPanes: (multiChartPanes) => set({ multiChartPanes: multiChartPanes.slice(0, 4) }),
      setDrawingTool: (drawingTool) => set({ drawingTool }),
      setDrawingLockAll: (drawingLockAll) => set({ drawingLockAll }),
      setDrawingHideAll: (drawingHideAll) => set({ drawingHideAll }),
      setDrawingEditMode: (drawingEditMode) => set({ drawingEditMode }),
      pushToast: (t) =>
        set((s) => {
          const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          const toasts = [...s.toasts, { ...t, id }].slice(-4);
          return { toasts };
        }),
      dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
      setUnreadAlerts: (n) => set((s) => ({ unreadAlerts: typeof n === "function" ? n(s.unreadAlerts) : n })),
      setResyncNotice: (resyncNotice) => set({ resyncNotice }),
      setReplaySetup: (replaySetup) => set({ replaySetup }),
    }),
    {
      name: "livetrader-workspace-v1",
      partialize: (s) => ({
        focusedInstrumentId: s.focusedInstrumentId,
        interval: s.interval,
        rightTab: s.rightTab,
        watchlist: s.watchlist,
        watchlistSort: s.watchlistSort,
        layout: s.layout,
        colorBlindMode: s.colorBlindMode,
        firstRunAck: s.firstRunAck,
        rightRailOpen: s.rightRailOpen,
        multiChart: s.multiChart,
        multiChartPanes: s.multiChartPanes,
      }),
    },
  ),
);

export function layoutToPut(layout: WorkspaceLayout) {
  return {
    name: layout.name,
    indicators: layout.indicators,
    chartType: layout.chartType,
    showVolume: layout.showVolume,
    showForecastCone: layout.showForecastCone,
    logScale: layout.logScale,
  };
}

export function fromServerLayout(l: Layout): WorkspaceLayout {
  return {
    name: l.name,
    indicators: l.indicators,
    chartType: l.chartType,
    showVolume: l.showVolume,
    showForecastCone: l.showForecastCone,
    logScale: l.logScale,
  };
}
