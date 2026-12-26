import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, Download, FlaskConical, Lock, Pause, Play, RotateCcw, SkipBack, SkipForward, X } from "lucide-react";
import type {
  AppStatus,
  Bar,
  Forecast,
  Instrument,
  RecapAvailability,
  RecapEvent,
  RecapEventKind,
  RecapResponse,
  TechnicalsSummary,
  WhatIfRequest,
  WhatIfResult,
} from "@livetrader/contracts";
import { INTERVAL_MS } from "@livetrader/contracts";
import { buildTechnicalsSummary, computeSnapshot } from "@livetrader/indicators";
import { biasFor, buildReadCopyText, generateRead, type ReadTechnicals } from "@livetrader/forecast-narrative";
import type { ChartCrosshairInfo, ChartEventMarker } from "@livetrader/chart";
import { apiGet, apiSend, csvDownload, errorMessage } from "../lib/api";
import { cn, fmtDateTime, fmtNum, fmtPct, fmtPrice, fmtSignedPriceMove, fmtTime, fmtVolume, intervalLabel, tzForInstrument, tzLabelShort } from "../lib/format";
import { isTypingTarget } from "../lib/hooks";
import { useWorkspace } from "../state/workspace";
import { useInstrument } from "./TopBar";
import { ChartCanvas, type ChartCanvasHandle } from "./ChartCanvas";
import { AnalysisPanel } from "./AnalysisTab";
import { Badge, Button, EmptyState, Field, IconButton, Spinner, Tabs, inputClass } from "./ui";

type ReplayTab = "recap" | "technicals" | "analysis" | "whatif";

const KINDS: Array<{ id: RecapEventKind; label: string; color: string }> = [
  { id: "trend", label: "Trend", color: "#4C8DFF" },
  { id: "momentum", label: "Momentum", color: "#F5A524" },
  { id: "volatility", label: "Volatility", color: "#B48CFF" },
  { id: "forecast", label: "Forecast", color: "#8B7CFF" },
  { id: "session", label: "Session", color: "#4CC3FF" },
];

interface LoadedSetup {
  instrumentId: string;
  date: string;
  interval: "1m" | "5m";
  session: "regular" | "extended" | "all";
}

export function ReplayWorkspace() {
  const focused = useWorkspace((s) => s.focusedInstrumentId);
  const workspaceInterval = useWorkspace((s) => s.interval);
  const layout = useWorkspace((s) => s.layout);
  const setLayout = useWorkspace((s) => s.setLayout);
  const colorBlind = useWorkspace((s) => s.colorBlindMode);
  const mode = useWorkspace((s) => s.mode);
  const setMode = useWorkspace((s) => s.setMode);
  const rightTab = useWorkspace((s) => s.rightTab);
  const setRightTab = useWorkspace((s) => s.setRightTab);
  const setModelCardOpen = useWorkspace((s) => s.setModelCardOpen);
  const pushToast = useWorkspace((s) => s.pushToast);
  const workspace = useWorkspace;

  const instrumentQ = useInstrument(focused);
  const inst: Instrument | undefined = instrumentQ.data?.instrument;
  const tz = tzForInstrument(inst);
  const tzLab = tzLabelShort(inst);
  const tick = inst?.tickSize ?? 0.01;

  const [setup, setSetup] = useState<LoadedSetup>({
    instrumentId: focused,
    date: "",
    interval: workspaceInterval === "5m" ? "5m" : "1m",
    session: "regular",
  });
  const [loaded, setLoaded] = useState<LoadedSetup | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [cursorTs, setCursorTs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [enabledKinds, setEnabledKinds] = useState<Record<RecapEventKind, boolean>>({ momentum: true, trend: true, volatility: true, forecast: true, session: true });
  const [copied, setCopied] = useState(false);
  const [whatIfResult, setWhatIfResult] = useState<WhatIfResult | null>(null);
  const [whatIfError, setWhatIfError] = useState<string | null>(null);
  const [whatIfBusy, setWhatIfBusy] = useState(false);

  // What-if form state
  const [wiDirection, setWiDirection] = useState<"long" | "short">("long");
  const [wiSizeType, setWiSizeType] = useState<"dollars" | "shares">("dollars");
  const [wiSize, setWiSize] = useState("1000");
  const [wiExitType, setWiExitType] = useState<"bars" | "target_stop" | "manual">("bars");
  const [wiBars, setWiBars] = useState("5");
  const [wiTargetAtr, setWiTargetAtr] = useState("2");
  const [wiStopAtr, setWiStopAtr] = useState("1.5");
  const [wiMaxBars, setWiMaxBars] = useState("60");
  const [wiSlippageBps, setWiSlippageBps] = useState("2");
  const [wiFeeBps, setWiFeeBps] = useState("0");

  const canvasRef = useRef<ChartCanvasHandle>(null);
  const cursorRef = useRef(0);
  const playingRef = useRef(false);
  const speedRef = useRef(1);
  const rafRef = useRef<number | null>(null);
  const lastFrameRef = useRef(0);
  const lastUiRef = useRef(0);
  const sessionCloseRef = useRef(0);
  const initializedKeyRef = useRef<string | null>(null);

  /* ------------------------------ availability ------------------------------ */

  // If focused symbol changes (watchlist/palette in replay), reset to setup for the new symbol.
  const prevFocusedRef = useRef(focused);
  useEffect(() => {
    if (prevFocusedRef.current !== focused) {
      prevFocusedRef.current = focused;
      setPlaying(false);
      playingRef.current = false;
      setLoaded(null);
      setSetup({ instrumentId: focused, date: "", interval: setup.interval, session: "regular" });
      setSetupError(null);
      setSelectedEventId(null);
      setWhatIfResult(null);
      setWhatIfError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focused]);

  const availQ = useQuery<RecapAvailability>({
    queryKey: ["recapAvailability", setup.instrumentId],
    queryFn: () => apiGet(`/api/v1/recap/${encodeURIComponent(setup.instrumentId)}/availability`),
    enabled: mode === "replay",
    staleTime: 30_000,
  });

  useEffect(() => {
    const avail = availQ.data;
    if (!avail) return;
    const dates = avail.dates ?? [];
    const availableDates = dates.filter((d) => d.available).map((d) => d.date);
    setSetup((s) => {
      if (s.instrumentId !== setup.instrumentId) return s;
      if (s.date && availableDates.includes(s.date)) return s;
      const fallback = avail.defaultDate && availableDates.includes(avail.defaultDate) ? avail.defaultDate : (availableDates[availableDates.length - 1] ?? "");
      return { ...s, date: fallback };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availQ.dataUpdatedAt, setup.instrumentId]);

  /* --------------------------------- recap --------------------------------- */

  const recapQ = useQuery<RecapResponse>({
    queryKey: ["recap", loaded?.instrumentId, loaded?.date, loaded?.interval, loaded?.session],
    queryFn: () => apiGet(`/api/v1/recap/${encodeURIComponent(loaded!.instrumentId)}?date=${loaded!.date}&interval=${loaded!.interval}&session=${loaded!.session}`),
    enabled: Boolean(loaded),
    staleTime: Infinity,
    retry: false,
  });
  const recap = loaded && recapQ.data ? recapQ.data : null;
  const intervalMs = INTERVAL_MS[loaded?.interval ?? "1m"];

  const key = recap ? `${recap.instrumentId}|${recap.sessionDate}|${recap.interval}` : null;

  // Initialize replay clock when a recap loads.
  useEffect(() => {
    if (!recap || !key) return;
    if (initializedKeyRef.current === key) return;
    initializedKeyRef.current = key;
    const first = recap.bars[0];
    const last = recap.bars[recap.bars.length - 1];
    if (!first || !last) return;
    const step = INTERVAL_MS[recap.interval];
    const sessionOpen = first.t;
    const sessionClose = last.t + step;
    // Start paused 15 minutes into the session (spec default), never before the first bar closes or after the close.
    const start = Math.min(sessionClose, Math.max(first.t + step, sessionOpen + 15 * 60_000));
    cursorRef.current = start;
    sessionCloseRef.current = sessionClose;
    setCursorTs(start);
    setPlaying(false);
    playingRef.current = false;
    setSpeed(1);
    setSelectedEventId(null);
    setWhatIfResult(null);
    setWhatIfError(null);
    setEnabledKinds({ momentum: true, trend: true, volatility: true, forecast: true, session: true });
    setRightTab("recap");
    setSetupError(null);
  }, [recap, key, setRightTab]);

  const bars = useMemo(() => recap?.bars ?? [], [recap]);
  const firstBar = bars[0];
  const lastBar = bars[bars.length - 1];
  const sessionOpen = firstBar?.t ?? 0;
  const sessionClose = sessionCloseRef.current || (lastBar ? lastBar.t + intervalMs : 0);

  const visibleCount = useMemo(() => {
    if (!recap || !bars.length) return 0;
    // bars are sorted ascending; visible/finalized when t + intervalMs <= cursorTs
    let lo = 0;
    let hi = bars.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid]!.t + intervalMs <= cursorTs) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }, [recap, bars, cursorTs, intervalMs]);
  const visibleBars = useMemo(() => bars.slice(0, visibleCount), [bars, visibleCount]);
  const lastVisible = visibleBars[visibleBars.length - 1] ?? null;

  /* ------------------------------- playback ------------------------------- */

  const startLoop = useCallback(() => {
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    lastFrameRef.current = performance.now();
    const tickFn = (ts: number) => {
      if (!playingRef.current) return;
      const dt = Math.min(250, Math.max(0, ts - lastFrameRef.current));
      lastFrameRef.current = ts;
      const next = Math.min(sessionCloseRef.current, cursorRef.current + dt * 60 * speedRef.current);
      cursorRef.current = next;
      const now = performance.now();
      if (now - lastUiRef.current > 50 || next >= sessionCloseRef.current) {
        lastUiRef.current = now;
        setCursorTs(next);
      }
      if (next >= sessionCloseRef.current) {
        playingRef.current = false;
        setPlaying(false);
        setCursorTs(sessionCloseRef.current);
        return;
      }
      rafRef.current = requestAnimationFrame(tickFn);
    };
    rafRef.current = requestAnimationFrame(tickFn);
  }, []);

  const pause = useCallback(() => {
    playingRef.current = false;
    setPlaying(false);
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    setCursorTs(cursorRef.current);
  }, []);

  const play = useCallback(() => {
    if (!recap) return;
    if (cursorRef.current >= sessionCloseRef.current - 1) {
      cursorRef.current = bars[0] ? bars[0].t + intervalMs : sessionOpen;
      setCursorTs(cursorRef.current);
    }
    playingRef.current = true;
    setPlaying(true);
    startLoop();
  }, [recap, bars, intervalMs, sessionOpen, startLoop]);

  const togglePlay = useCallback(() => {
    if (playingRef.current) pause();
    else play();
  }, [pause, play]);

  const setCursor = useCallback((ts: number) => {
    const clamped = Math.min(sessionCloseRef.current, Math.max(sessionOpen, ts));
    cursorRef.current = clamped;
    setCursorTs(clamped);
  }, [sessionOpen]);

  const step = useCallback(
    (dir: 1 | -1) => {
      if (!recap) return;
      pause();
      const count = visibleCount;
      if (dir === 1) {
        if (count < bars.length) setCursor(bars[count]!.t + intervalMs);
        else setCursor(sessionClose);
      } else {
        if (count >= 2) setCursor(bars[count - 2]!.t + intervalMs);
        else setCursor(sessionOpen);
      }
    },
    [recap, pause, visibleCount, bars, intervalMs, sessionClose, sessionOpen, setCursor],
  );

  const restart = useCallback(() => {
    if (!recap || !bars.length) return;
    pause();
    setCursor(Math.min(sessionClose, Math.max(bars[0]!.t + intervalMs, sessionOpen + 15 * 60_000)));
    setSelectedEventId(null);
    setWhatIfResult(null);
  }, [recap, bars, pause, setCursor, sessionClose, sessionOpen]);

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);
  useEffect(() => {
    return () => {
      playingRef.current = false;
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    };
  }, []);
  useEffect(() => {
    if (mode !== "replay") return;
    if (playingRef.current) setPlaying(true);
    return () => {
      playingRef.current = false;
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
    };
  }, [mode]);

  // Keyboard: Space play/pause, arrows step when paused, L exits.
  useEffect(() => {
    if (mode !== "replay") return;
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      const st = workspace.getState();
      if (st.paletteOpen || st.settingsOpen || st.alertsOpen || st.indicatorManagerOpen || st.modelCardOpen) return;
      if (e.key === "l" || e.key === "L") {
        e.preventDefault();
        pause();
        setMode("live");
        return;
      }
      if (!recap) return;
      if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        step(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        step(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, recap, togglePlay, step, pause, setMode, workspace]);

  /* ----------------------- chart + point-in-time state ----------------------- */

  useEffect(() => {
    if (!recap) return;
    canvasRef.current?.setWarmupBars(recap.warmupBars);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recap, layout.indicators, layout.showVolume, layout.logScale, layout.chartType, layout.indicators]);

  useEffect(() => {
    if (!recap) return;
    canvasRef.current?.setBars(visibleBars);
  }, [visibleBars, recap]);

  const combined = useMemo(() => [...(recap?.warmupBars ?? []), ...visibleBars], [recap?.warmupBars, visibleBars]);
  const snapshot = useMemo(() => {
    if (!recap || !combined.length) return null;
    return computeSnapshot(recap.instrumentId, recap.interval, combined, {
      includeFormingBar: false,
      finalized: true,
      ctx: { timezone: tz },
    });
  }, [recap, combined, tz]);

  const technicals: TechnicalsSummary | null = useMemo(() => {
    if (!recap || !snapshot || !lastVisible) return null;
    const prevBars = combined.slice(0, -1);
    let previous: Record<string, Record<string, number | null>> | undefined;
    if (prevBars.length > 1) {
      previous = computeSnapshot(recap.instrumentId, recap.interval, prevBars, { includeFormingBar: false, finalized: true, ctx: { timezone: tz } }).values;
    }
    return buildTechnicalsSummary({ snapshot, close: lastVisible.c, previous });
  }, [recap, snapshot, lastVisible, combined, tz]);

  const anchorAsOf = lastVisible ? lastVisible.t + intervalMs : null;
  const pointForecasts: Forecast[] = useMemo(() => {
    if (!recap || anchorAsOf == null) return [];
    return recap.forecasts.filter((f) => f.asOf === anchorAsOf && f.status === "ok").sort((a, b) => a.horizonMinutes - b.horizonMinutes);
  }, [recap, anchorAsOf]);
  const hasPitForecast = pointForecasts.length > 0;
  const coneForecast = useMemo(() => (hasPitForecast ? [...pointForecasts].sort((a, b) => b.horizonMinutes - a.horizonMinutes)[0] ?? null : null), [pointForecasts, hasPitForecast]);

  const readTechnicals: ReadTechnicals | undefined = useMemo(() => {
    if (!snapshot || !lastVisible) return undefined;
    const v = snapshot.values;
    return {
      close: lastVisible.c,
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
  }, [snapshot, lastVisible]);

  const replayRead = useMemo(() => {
    if (!recap || !lastVisible) return "";
    const read = generateRead({
      timezone: tz,
      freshness: recap.dataSource,
      phase: recap.instrumentId.startsWith("crypto_spot:") ? "24/7" : "open",
      forecasts: pointForecasts,
      technicals: readTechnicals,
      nextUpdateAt: null,
    });
    return read;
  }, [recap, lastVisible, tz, pointForecasts, readTechnicals]);

  const replayForecastBundleLike = recap && lastVisible
    ? {
        timezone: tz,
        freshness: recap.dataSource,
        phase: (recap.instrumentId.startsWith("crypto_spot:") ? "24/7" : "open") as "24/7" | "open",
        forecasts: pointForecasts,
        lastValid: [] as Forecast[],
        nextUpdateAt: anchorAsOf,
      }
    : null;

  const copyRead = async () => {
    if (!replayRead || !replayForecastBundleLike) return;
    const text = buildReadCopyText(
      {
        timezone: replayForecastBundleLike.timezone,
        freshness: replayForecastBundleLike.freshness,
        phase: replayForecastBundleLike.phase,
        forecasts: replayForecastBundleLike.forecasts,
        lastValid: [],
        nextUpdateAt: anchorAsOf,
      },
      replayRead,
    );
    try {
      await navigator.clipboard.writeText(`Replay ${loaded?.date} ${loaded?.interval} · ${lastVisible ? fmtTime(anchorAsOf ?? 0, tz, true) + " " + tzLab : ""}\n${text}\nHindsight simulation from historical data. Not a track record.`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      pushToast({ kind: "warning", title: "Clipboard unavailable" });
    }
  };

  // Events visible at the replay cursor only (no lookahead in the UI either).
  const visibleEvents = useMemo(() => {
    if (!recap) return [];
    return recap.events.filter((e) => e.ts <= cursorTs + 0.5 && enabledKinds[e.kind]);
  }, [recap, cursorTs, enabledKinds]);

  const eventsByRuleCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of visibleEvents) m.set(e.ruleId, (m.get(e.ruleId) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [visibleEvents]);

  useEffect(() => {
    if (!recap) {
      canvasRef.current?.setMarkers([]);
      return;
    }
    const markers: ChartEventMarker[] = visibleEvents.map((e) => ({
      ts: e.ts,
      barTimeMs: e.ts - intervalMs,
      kind: e.kind,
      directionHint: e.directionHint,
      ruleId: e.ruleId,
    }));
    canvasRef.current?.setMarkers(markers);
  }, [visibleEvents, recap, intervalMs, layout.indicators]);

  const selectedEvent = useMemo(() => (recap && selectedEventId ? recap.events.find((e) => e.id === selectedEventId) ?? null : null), [recap, selectedEventId]);

  const seekToEvent = (e: RecapEvent) => {
    pause();
    setCursor(Math.max(cursorRef.current, e.ts));
    setSelectedEventId(e.id);
    setWhatIfResult(null);
    setWhatIfError(null);
    canvasRef.current?.goToTime(e.ts - intervalMs);
  };

  const onCrosshair = useCallback((info: ChartCrosshairInfo | null) => {
    window.dispatchEvent(new CustomEvent("lt-crosshair", { detail: info }));
  }, []);
  useEffect(() => {
    return () => {
      window.dispatchEvent(new CustomEvent("lt-crosshair", { detail: null }));
    };
  }, []);

  /* -------------------------------- what-if -------------------------------- */

  const submitWhatIf = async () => {
    if (!recap || !selectedEvent) return;
    setWhatIfError(null);
    setWhatIfBusy(true);
    try {
      const size = Number(wiSize);
      if (!Number.isFinite(size) || size <= 0) throw new Error("Size must be a positive number");
      let exitRule: WhatIfRequest["exitRule"];
      if (wiExitType === "bars") {
        const b = Number(wiBars);
        if (!Number.isInteger(b) || b < 1 || b > 240) throw new Error("Bars to hold must be a whole number between 1 and 240");
        exitRule = { type: "bars", bars: b };
      } else if (wiExitType === "target_stop") {
        const targetAtr = Number(wiTargetAtr);
        const stopAtr = Number(wiStopAtr);
        const maxBars = Number(wiMaxBars);
        if (!(targetAtr > 0) || !(stopAtr > 0)) throw new Error("Target and stop ATR multiples must be positive");
        if (!Number.isInteger(maxBars) || maxBars < 1 || maxBars > 240) throw new Error("Max bars must be a whole number between 1 and 240");
        exitRule = { type: "target_stop", targetAtr, stopAtr, maxBars };
      } else {
        if (!(cursorTs > selectedEvent.ts)) throw new Error("Move the replay cursor past the event (manual exit = current replay cursor bar close)");
        exitRule = { type: "manual", exitTs: cursorTs };
      }
      const slippage = Number(wiSlippageBps);
      const feeBps = Number(wiFeeBps);
      if (!(slippage >= 0) || !(feeBps >= 0)) throw new Error("Slippage and fee bps must be non-negative");
      const req: WhatIfRequest = {
        instrumentId: recap.instrumentId,
        date: recap.sessionDate,
        interval: recap.interval,
        ruleId: selectedEvent.ruleId,
        eventTs: selectedEvent.ts,
        direction: wiDirection,
        sizeType: wiSizeType,
        size,
        exitRule,
        slippageBps: slippage,
        feeBps,
        commissionPerTrade: 0,
      };
      const res = await apiSend<WhatIfResult>("POST", "/api/v1/recap/what-if", req);
      setWhatIfResult(res);
    } catch (e) {
      setWhatIfError(errorMessage(e));
      setWhatIfResult(null);
    } finally {
      setWhatIfBusy(false);
    }
  };

  if (mode !== "replay") return null;

  const setupAvailableDates = (availQ.data?.dates ?? []).filter((d) => d.available);
  const startReplay = () => {
    if (!setup.date) {
      setSetupError("Choose a trading date with available data.");
      return;
    }
    setSetupError(null);
    setWhatIfResult(null);
    setWhatIfError(null);
    setLoaded({ ...setup });
  };

  const analysisQuote = useMemo(() => {
    if (!visibleBars.length || !lastVisible) return null;
    return {
      last: lastVisible.c,
      open: visibleBars[0]!.o,
      high: Math.max(...visibleBars.map((b) => b.h)),
      low: Math.min(...visibleBars.map((b) => b.l)),
      prevClose: 0,
      volume: visibleBars.reduce((a, b) => a + b.v, 0),
    };
  }, [visibleBars, lastVisible]);

  return (
    <div className="flex min-h-0 flex-1" data-testid="replay-workspace">
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Replay header */}
        <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface px-3 py-2">
          <Badge tone="forecast">REPLAY</Badge>
          <span className="text-xs font-semibold text-text">{inst?.symbol ?? focused.split(":")[1]}</span>
          <span className="text-[11px] text-muted">{inst?.name}</span>
          {loaded && recap && (
            <>
              <Badge tone="muted">{loaded.date}</Badge>
              <Badge tone="muted">{intervalLabel(loaded.interval)}</Badge>
              <Badge tone="muted">regular session</Badge>
              <span className="ml-auto mono text-xs text-text" data-testid="replay-clock">
                {fmtTime(cursorTs, tz, true)} {tzLab}
              </span>
              <span className="hidden text-[10px] text-muted md:inline">
                replay clock · paused: step with ←/→ · Space play/pause
              </span>
            </>
          )}
          {loaded && (
            <Button size="sm" variant="ghost" onClick={() => { pause(); setLoaded(null); setSetup({ ...loaded }); }} data-testid="change-replay-session">
              Change session
            </Button>
          )}
          <Button size="sm" variant="secondary" className={loaded ? "" : "ml-auto"} onClick={() => { pause(); setMode("live"); }} title="Exit replay and return to the live feed (L)" data-testid="exit-replay">
            Go Live
          </Button>
        </div>

        {!loaded ? (
          <ReplaySetupSheet
            setup={setup}
            setSetup={setSetup}
            availability={availQ.data}
            loadingAvailability={availQ.isLoading}
            availabilityError={availQ.isError ? errorMessage(availQ.error) : null}
            loadingRecap={recapQ.isFetching}
            recapError={setupError ?? (recapQ.isError ? errorMessage(recapQ.error) : null)}
            dates={setupAvailableDates}
            instrumentName={inst?.name ?? ""}
            tz={tz}
            onStart={startReplay}
          />
        ) : recapQ.isLoading || !recap ? (
          <div className="flex flex-1 items-center justify-center">
            {recapQ.isError ? (
              <div className="max-w-md rounded border border-down/40 bg-surface p-4 text-center text-xs">
                <div className="mb-1 font-semibold text-down">Replay unavailable</div>
                <div className="mb-3 text-muted" data-testid="replay-error">{errorMessage(recapQ.error)}</div>
                <div className="flex justify-center gap-2">
                  <Button size="sm" onClick={() => void recapQ.refetch()}>Retry</Button>
                  <Button size="sm" variant="ghost" onClick={() => setLoaded(null)}>Change setup</Button>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2 text-xs text-muted">
                <Spinner /> Loading session bars, warm-up, and point-in-time artifacts…
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Playback controls */}
            <div className="flex flex-wrap items-center gap-2 border-b border-border bg-bg px-3 py-2" role="group" aria-label="Replay playback controls" data-testid="replay-controls">
              <Button size="sm" variant={playing ? "secondary" : "primary"} onClick={togglePlay} aria-label={playing ? "Pause replay" : "Play replay"} data-testid="replay-play">
                {playing ? <Pause size={13} /> : <Play size={13} />} {playing ? "Pause" : cursorTs >= sessionClose - 1 ? "Replay again" : "Play"}
              </Button>
              <IconButton label="Step back one bar (←)" onClick={() => step(-1)} data-testid="replay-step-back">
                <SkipBack size={14} />
              </IconButton>
              <IconButton label="Step forward one bar (→)" onClick={() => step(1)} data-testid="replay-step-forward">
                <SkipForward size={14} />
              </IconButton>
              <label className="flex items-center gap-1.5 text-[11px] text-muted">
                Speed
                <select
                  value={speed}
                  onChange={(e) => setSpeed(Number(e.target.value))}
                  className="rounded border border-border bg-surface px-1.5 py-1 text-xs text-text focus:border-accent focus:outline-none"
                  aria-label="Replay speed"
                  data-testid="replay-speed"
                >
                  {[1, 2, 5, 15, 30].map((s) => (
                    <option key={s} value={s}>
                      {s}×
                    </option>
                  ))}
                </select>
              </label>
              <IconButton label="Restart replay from 15 minutes into the session" onClick={restart} data-testid="replay-restart">
                <RotateCcw size={14} />
              </IconButton>
              <input
                type="range"
                min={sessionOpen}
                max={sessionClose}
                step={intervalMs}
                value={Math.min(sessionClose, Math.max(sessionOpen, cursorTs))}
                onChange={(e) => {
                  pause();
                  setCursor(Number(e.target.value));
                }}
                className="h-1.5 min-w-[160px] flex-1 cursor-pointer accent-[#8B7CFF]"
                aria-label="Replay session scrubber"
                data-testid="replay-scrubber"
              />
              <span className="mono text-[11px] text-muted">
                {visibleCount}/{bars.length} bars
              </span>
              <span className="text-[10px] font-semibold uppercase tracking-wide text-forecast">Hindsight simulation · not a track record</span>
              {cursorTs >= sessionClose - 1 && (
                <span className="rounded border border-up/40 bg-up/10 px-2 py-0.5 text-[11px] text-up" data-testid="session-complete">
                  Session complete
                </span>
              )}
            </div>

            {/* Replay price header */}
            {lastVisible && (
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-border bg-surface/60 px-3 py-2 text-[11px]">
                <span className="text-[10px] uppercase tracking-wide text-muted">Replay bar {visibleCount} of {bars.length}</span>
                <span className="mono text-xl font-semibold leading-none text-text" data-testid="replay-last-price">
                  {fmtPrice(lastVisible.c, tick)}
                </span>
                <span className="mono text-text/90">
                  O {fmtPrice(lastVisible.o, tick)} H {fmtPrice(lastVisible.h, tick)} L {fmtPrice(lastVisible.l, tick)} C {fmtPrice(lastVisible.c, tick)}
                </span>
                <span className="mono text-muted">Vol {fmtVolume(lastVisible.v)}</span>
                <span className="text-muted">
                  bar {fmtTime(lastVisible.t, tz)}–{fmtTime(lastVisible.t + intervalMs, tz)} {tzLab} · bid/ask/spread hidden (no historical quotes)
                </span>
              </div>
            )}

            <div className="relative min-h-0 flex-1 bg-bg">
              <ChartCanvas
                ref={canvasRef}
                instrumentId={recap.instrumentId}
                interval={recap.interval}
                timezone={tz}
                tickSize={tick}
                configs={layout.indicators}
                showVolume={layout.showVolume}
                logScale={layout.logScale}
                chartType={layout.chartType}
                colorBlind={colorBlind}
                showCone={layout.showForecastCone && hasPitForecast}
                forecast={coneForecast}
                onCrosshair={onCrosshair}
                drawings={[]}
                drawingTool="cursor"
                editMode={false}
              />
              {visibleCount === 0 && (
                <div className="pointer-events-none absolute inset-x-0 top-3 mx-auto w-fit rounded border border-border bg-surface/90 px-3 py-1 text-[11px] text-muted">
                  Replay cursor is before the first finalized bar — press Play or step forward.
                </div>
              )}
              <div className="pointer-events-none absolute bottom-2 left-2 max-w-md rounded border border-forecast/30 bg-surface/90 px-2.5 py-1 text-[10px] leading-relaxed text-forecast">
                Replay reconstructs the session bar by bar; indicators use only warm-up + bars closing at or before the replay cursor. No live subscriptions are active for this pane.
              </div>
            </div>
          </>
        )}
      </div>

      {/* Replay right rail */}
      {loaded && recap && (
        <aside className="hidden w-[380px] shrink-0 flex-col border-l border-border bg-surface lg:flex" aria-label="Replay insights" data-testid="replay-rail">
          <div className="border-b border-border p-2">
            <Tabs<ReplayTab>
              tabs={[
                { id: "recap", label: "Recap" },
                { id: "technicals", label: "Technicals" },
                { id: "analysis", label: "Analysis" },
                { id: "whatif", label: "What-if" },
              ]}
              value={rightTab === "technicals" || rightTab === "analysis" || rightTab === "whatif" ? rightTab : "recap"}
              onChange={(t) => setRightTab(t === "whatif" ? "whatif" : t === "analysis" ? "analysis" : t === "technicals" ? "technicals" : "recap")}
            />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {(rightTab === "recap" || rightTab === "forecast") && (
              <div className="flex flex-col gap-3 p-3" data-testid="replay-recap-tab">
                <div className="rounded border border-forecast/30 bg-forecast/10 px-2.5 py-1.5 text-[11px] text-forecast">
                  Hindsight simulation from historical data. Not a track record. Rule-triggered events are study observations — not professional trades, “buy/sell” signals, or advice.
                </div>

                {/* Point-in-time forecast */}
                <section aria-label="Point-in-time forecast">
                  <div className="mb-1.5 flex items-center gap-1.5">
                    <FlaskConical size={14} className="text-forecast" />
                    <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">Point-in-time forecast</h3>
                    <Badge tone="forecast">Experimental</Badge>
                  </div>
                  {lastVisible ? (
                    hasPitForecast ? (
                      <div className="flex flex-col gap-2" data-testid="replay-forecast">
                        <div className="text-[10px] text-muted">
                          Anchor bar closes {fmtTime(anchorAsOf ?? 0, tz)} {tzLab} @ <span className="mono text-text/90">{fmtPrice(coneForecast?.anchorPrice ?? lastVisible.c, tick)}</span> ·{}
                          {" "}
                          {pointForecasts.length} stored horizon{pointForecasts.length === 1 ? "" : "s"}
                        </div>
                        {pointForecasts.map((f) => {
                          if (f.anchorPrice == null || f.quantiles == null || f.directionProbUp == null) return null;
                          const q = f.quantiles;
                          const b = biasFor(f.directionProbUp);
                          return (
                            <div key={f.id} className="rounded border border-border bg-bg/50 px-2.5 py-2" data-testid={`replay-forecast-${f.horizonMinutes}m`}>
                              <div className="flex items-baseline gap-2">
                                <span className="mono text-[11px] font-semibold text-muted">{f.horizonMinutes} MIN</span>
                                <span className="mono text-sm font-semibold text-text">
                                  {Math.round(f.directionProbUp * 100)}% {b.direction >= 0 ? "↑" : "↓"}
                                </span>
                                <span className="text-[11px] text-text/90">{b.coinFlip ? "near a coin flip" : b.label}</span>
                              </div>
                              <div className="mt-0.5 text-[11px] text-muted">
                                Median <span className="mono text-text/90">{fmtPct(q.p50 * 100)} ({fmtSignedPriceMove(f.anchorPrice * q.p50, tick)})</span> · 80% range{" "}
                                <span className="mono text-text/90">
                                  {fmtPct(q.p10 * 100)} … {fmtPct(q.p90 * 100)}
                                </span>{" "}
                                <span className="mono">
                                  ({fmtPrice(f.anchorPrice * (1 + q.p10), tick)}–{fmtPrice(f.anchorPrice * (1 + q.p90), tick)})
                                </span>
                              </div>
                              <div className="mt-0.5 text-[10px] text-muted">
                                P(close above {fmtPrice(f.anchorPrice, tick)} in {f.horizonMinutes} min) · n={f.sampleSize ?? "—"} · <span className="mono">{f.modelVersion}</span> · as of {fmtTime(f.asOf, tz, true)} {tzLab}
                              </div>
                            </div>
                          );
                        })}
                        <label className="flex cursor-pointer items-center justify-between gap-2 rounded border border-border bg-raised/30 px-2.5 py-1.5 text-[11px]">
                          <span className="text-text">
                            Show forecast cone <span className="text-[10px] text-muted">(furthest valid horizon: {coneForecast?.horizonMinutes}m)</span>
                          </span>
                          <input type="checkbox" checked={layout.showForecastCone} onChange={(e) => setLayout({ showForecastCone: e.target.checked })} className="h-3.5 w-3.5 accent-[#4C8DFF]" data-testid="replay-cone-toggle" />
                        </label>
                        <section className="rounded border border-border bg-bg/60 p-2.5" aria-live="polite" data-testid="replay-read">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-muted">Read · computed from point-in-time values</span>
                            <Button size="sm" variant="ghost" onClick={() => void copyRead()} data-testid="replay-copy-read">
                              {copied ? <Check size={12} /> : <Copy size={12} />} {copied ? "Copied" : "Copy"}
                            </Button>
                          </div>
                          <p className="mt-1 text-[11px] leading-relaxed text-text">{replayRead}</p>
                          <div className="mt-1 flex items-center justify-between text-[10px] text-muted">
                            <span>Deterministic · no LLM · replay of stored artifacts</span>
                            <button type="button" className="text-accent hover:underline" onClick={() => setModelCardOpen(true)}>
                              Model card
                            </button>
                          </div>
                        </section>
                      </div>
                    ) : (
                      <div className="rounded border border-border bg-bg/50 px-2.5 py-2 text-[11px] text-muted" data-testid="replay-no-forecast">
                        <div className="font-medium text-text">No historical forecast available for this bar.</div>
                        <p className="mt-1">{recap.pointInTimeNote}</p>
                        <p className="mt-1 text-[10px]">No cone is rendered and no retrospective model output is substituted. {lastVisible ? `Anchor bar close ${fmtTime(lastVisible.t + intervalMs, tz)} ${tzLab}.` : ""}</p>
                      </div>
                    )
                  ) : (
                    <div className="text-[11px] text-muted">Step forward to the first finalized bar to see point-in-time state.</div>
                  )}
                  <p className="mt-1.5 text-[10px] text-muted">{recap.pointInTimeNote}</p>
                </section>

                {/* Events */}
                <section aria-label="Rule-triggered study events">
                  <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">Rule-triggered study events ({visibleEvents.length})</h3>
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {KINDS.map((k) => {
                      const count = visibleEvents.filter((e) => e.kind === k.id).length;
                      return (
                        <button
                          key={k.id}
                          type="button"
                          onClick={() => setEnabledKinds((prev) => ({ ...prev, [k.id]: !prev[k.id] }))}
                          aria-pressed={enabledKinds[k.id]}
                          className={cn("flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium", enabledKinds[k.id] ? "border-border bg-raised text-text" : "border-border bg-transparent text-muted line-through")}
                          title={`Toggle ${k.label} events & chart markers`}
                        >
                          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: k.color }} />
                          {k.label} · {count}
                        </button>
                      );
                    })}
                  </div>
                  <div className="mb-2 flex flex-wrap gap-1">
                    {eventsByRuleCounts.map(([ruleId, count]) => (
                      <span key={ruleId} className="rounded border border-border bg-bg/50 px-1.5 py-0.5 font-mono text-[9px] text-muted" title="Count of visible rule triggers (not profit)">
                        {ruleId} ×{count}
                      </span>
                    ))}
                  </div>
                  {visibleEvents.length === 0 ? (
                    <EmptyState title="No events yet at this replay time">Events appear only once their bar closes at or before the replay cursor. Try Play or step forward.</EmptyState>
                  ) : (
                    <div className="flex max-h-72 flex-col gap-1 overflow-y-auto pr-1">
                      {visibleEvents.map((e) => (
                        <div key={e.id} className={cn("rounded border px-2.5 py-1.5", selectedEventId === e.id ? "border-accent/60 bg-accent/10" : "border-border bg-bg/40")} data-testid="replay-event-row">
                          <div className="flex items-center gap-2">
                            <span className="mono text-[10px] text-muted">{fmtTime(e.ts, tz, true)}</span>
                            <span className="mono text-[10px] text-text/90">{fmtPrice(e.price, tick)}</span>
                            <Badge tone={e.kind === "forecast" ? "forecast" : e.kind === "volatility" ? "warning" : e.directionHint === "down" ? "down" : e.directionHint === "up" ? "up" : "muted"} className="px-1 py-0 text-[9px]">
                              {e.kind}
                            </Badge>
                            <span className="ml-auto mono text-[9px] text-muted">{e.ruleId}</span>
                          </div>
                          <button type="button" onClick={() => seekToEvent(e)} className="mt-0.5 block w-full text-left text-[11px] text-text hover:text-accent" title="Seek replay cursor to this event and select it">
                            {e.ruleText}
                          </button>
                          <div className="mt-1 flex items-center gap-2 text-[10px]">
                            <button
                              type="button"
                              onClick={() => {
                                seekToEvent(e);
                                setRightTab("whatif");
                              }}
                              className="rounded border border-border bg-raised px-1.5 py-0.5 text-muted hover:border-accent/50 hover:text-accent"
                              data-testid="event-to-whatif"
                            >
                              What-if this event →
                            </button>
                            {e.relatedForecastId && <span className="truncate text-muted">linked forecast {e.relatedForecastId.split("|").slice(2, 4).join("m · ")}m</span>}
                            {selectedEventId === e.id && <span className="ml-auto text-accent">selected</span>}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  <p className="mt-1.5 text-[10px] leading-relaxed text-muted">
                    Versioned rule set: RSI(14) 30/70 crosses, close vs session VWAP, EMA(9/21) crosses, MACD(12,26,9) crosses, ATR(14) ≥ 25% above 20-bar average, forecast P(up) ≥ 60% / ≤ 40% (status ok only), and
                    first-15-minute opening range breakout on 5m bars. A rule fires only when its bar has closed at or before the cursor.
                  </p>
                </section>
                <p className="text-[10px] leading-relaxed text-muted">
                  Data source: {recap.dataSource === "demo" ? "Demo simulator (synthetic history — not real market data)" : "licensed provider history"} · option-chain history: unavailable (options what-if disabled; prices are
                  never synthesized).
                </p>
              </div>
            )}

            {rightTab === "technicals" && (
              <div className="flex flex-col gap-3 p-3" data-testid="replay-technicals-tab">
                <div>
                  <h3 className="text-sm font-semibold text-text">Replay Technicals</h3>
                  <p className="text-[11px] text-muted">
                    Computed from warm-up + {visibleBars.length} bar{visibleBars.length === 1 ? "" : "s"} finalized at or before {fmtTime(cursorTs, tz)} {tzLab}. Closed-bar basis only.
                  </p>
                </div>
                {!technicals || !snapshot || visibleBars.length === 0 ? (
                  <EmptyState title="No bars visible at the replay cursor yet">Press Play or step forward to finalize bars; indicators remain in warm-up until enough bars exist (never zero-filled).</EmptyState>
                ) : (
                  <>
                    {technicals.lines.map((l) => (
                      <div key={l.ruleId} className="rounded border border-border bg-bg/50 px-3 py-2">
                        <div className="flex items-baseline justify-between">
                          <span className="text-[11px] font-semibold text-text">{l.label}</span>
                          <span className="mono text-[9px] text-muted">{l.ruleId}</span>
                        </div>
                        <p className="mt-0.5 text-xs text-text/90">{l.text}</p>
                      </div>
                    ))}
                    <section>
                      <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">Conditions met (observations)</h4>
                      <div className="flex flex-col gap-1">
                        {technicals.conditions.map((c) => (
                          <div key={c.ruleId} className={cn("flex items-center gap-2 rounded border px-2.5 py-1 text-[11px]", c.met ? "border-accent/30 bg-accent/10 text-text" : "border-border bg-bg/30 text-muted")}>
                            <span>{c.met ? "✓" : "○"}</span>
                            <span>{c.text}</span>
                            <span className="ml-auto mono text-[9px] text-muted">{c.ruleId}</span>
                          </div>
                        ))}
                      </div>
                    </section>
                    <section>
                      <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">Indicator values at cursor ({snapshot.latest.length})</h4>
                      <div className="flex max-h-64 flex-col gap-1 overflow-y-auto pr-1">
                        {snapshot.latest.map((ind) => {
                          const active = layout.indicators.some((c) => c.key === ind.key && c.visible !== false);
                          if (!active) return null;
                          return (
                            <div key={ind.key} className="rounded border border-border bg-bg/40 px-2.5 py-1.5">
                              <div className="flex items-center gap-2">
                                <span className="text-[11px] text-text">{ind.name}</span>
                                <span className="mono text-[9px] text-muted">{ind.key}</span>
                                <Badge tone={ind.state === "warming_up" ? "neutral" : ind.state === "bullish" ? "up" : ind.state === "bearish" ? "down" : ind.state === "overbought" ? "warning" : ind.state === "oversold" ? "info" : "muted"} className="ml-auto px-1 py-0 text-[9px]">
                                  {ind.state === "warming_up" ? `warming up · needs ${ind.warmupRemaining} more` : ind.state}
                                </Badge>
                              </div>
                              <div className="mt-0.5 flex flex-wrap gap-x-3 font-mono text-[10px] text-text/90">
                                {Object.entries(ind.values).map(([k, v]) => (
                                  <span key={k}>
                                    <span className="text-muted">{k}</span> {v == null ? "—" : fmtNum(v, 2)}
                                  </span>
                                ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  </>
                )}
                <p className="text-[10px] text-muted">Indicator math is shared with live charts and server snapshots; values at the cursor depend only on days/history available at that point (warm-up bars close before session open).</p>
              </div>
            )}

            {rightTab === "whatif" && (
              <div className="flex flex-col gap-3 p-3" data-testid="replay-whatif-tab">
                <div className="rounded border border-warning/30 bg-warning/5 px-2.5 py-1.5 text-[11px] text-warning">
                  Hypothetical replay using historical data. Hindsight simulation, not a track record. Fees/slippage assumptions shown. Entry is the next bar's open after the signal close.
                </div>
                {!selectedEvent ? (
                  <EmptyState title="Select an event first">
                    Open the <button type="button" className="text-accent hover:underline" onClick={() => setRightTab("recap")}>Recap</button> tab and click “What-if this event →” on a rule-triggered event. No event is selected yet; nothing is simulated by default.
                  </EmptyState>
                ) : (
                  <>
                    <section className="rounded border border-border bg-bg/50 px-3 py-2 text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-text">{selectedEvent.ruleText}</span>
                        <span className="mono text-[10px] text-muted">{selectedEvent.ruleId}</span>
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-muted">
                        {selectedEvent.sessionDate} · signal close {fmtTime(selectedEvent.ts, tz, true)} {tzLab} · close {fmtPrice(selectedEvent.price, tick)} · hint {selectedEvent.directionHint ?? "—"}
                      </div>
                    </section>
                    <section className="grid gap-2 rounded border border-border bg-raised/30 p-3">
                      <div className="grid grid-cols-2 gap-2">
                        <Field label="Counterfactual direction" hint="Educational counterfactual only — no orders are placed.">
                          <select value={wiDirection} onChange={(e) => setWiDirection(e.target.value as "long" | "short")} className={inputClass} data-testid="whatif-direction">
                            <option value="long">Long</option>
                            <option value="short">Short (counterfactual only)</option>
                          </select>
                        </Field>
                        <Field label="Size type">
                          <select value={wiSizeType} onChange={(e) => setWiSizeType(e.target.value as "dollars" | "shares")} className={inputClass}>
                            <option value="dollars">Dollars</option>
                            <option value="shares">Shares / units</option>
                          </select>
                        </Field>
                        <Field label={wiSizeType === "dollars" ? "Size ($ notional)" : "Size (shares/units)"}>
                          <input type="number" step="any" value={wiSize} onChange={(e) => setWiSize(e.target.value)} className={inputClass} data-testid="whatif-size" />
                        </Field>
                        <Field label="Exit rule">
                          <select value={wiExitType} onChange={(e) => setWiExitType(e.target.value as "bars" | "target_stop" | "manual")} className={inputClass} data-testid="whatif-exit-type">
                            <option value="bars">Fixed bars</option>
                            <option value="target_stop">ATR target / stop</option>
                            <option value="manual">Manual — current replay cursor bar</option>
                          </select>
                        </Field>
                      </div>
                      {wiExitType === "bars" && (
                        <Field label="Bars to hold after entry (exit at that bar's close + slippage)">
                          <input type="number" min="1" max="240" step="1" value={wiBars} onChange={(e) => setWiBars(e.target.value)} className={inputClass} data-testid="whatif-bars" />
                        </Field>
                      )}
                      {wiExitType === "target_stop" && (
                        <div className="grid grid-cols-3 gap-2">
                          <Field label="Target × ATR">
                            <input type="number" step="any" value={wiTargetAtr} onChange={(e) => setWiTargetAtr(e.target.value)} className={inputClass} />
                          </Field>
                          <Field label="Stop × ATR">
                            <input type="number" step="any" value={wiStopAtr} onChange={(e) => setWiStopAtr(e.target.value)} className={inputClass} />
                          </Field>
                          <Field label="Max bars">
                            <input type="number" min="1" max="240" step="1" value={wiMaxBars} onChange={(e) => setWiMaxBars(e.target.value)} className={inputClass} />
                          </Field>
                        </div>
                      )}
                      {wiExitType === "manual" && (
                        <div className="rounded border border-border bg-bg/50 px-2 py-1.5 text-[11px] text-muted">
                          Manual exit uses the current replay cursor: <span className="mono text-text">{fmtTime(cursorTs, tz, true)} {tzLab}</span> → exit at the close of the last bar finalized at/before the cursor.
                          {cursorTs <= selectedEvent.ts && <span className="text-warning"> Move the cursor past the event first.</span>}
                        </div>
                      )}
                      {wiExitType === "target_stop" && (
                        <p className="text-[10px] leading-relaxed text-muted">
                          Target and stop are ATR multiples at the signal bar close. If both levels are touched in the same bar without tick data, the stop is assumed hit first (conservative). Neither hit by max bars → exit at
                          last bar close.
                        </p>
                      )}
                      <div className="grid grid-cols-2 gap-2">
                        <Field label="Slippage (bps)">
                          <input type="number" step="any" min="0" value={wiSlippageBps} onChange={(e) => setWiSlippageBps(e.target.value)} className={inputClass} />
                        </Field>
                        <Field label="Fees (bps of notional)">
                          <input type="number" step="any" min="0" value={wiFeeBps} onChange={(e) => setWiFeeBps(e.target.value)} className={inputClass} />
                        </Field>
                      </div>
                      {whatIfError && (
                        <div className="rounded border border-down/40 bg-down/10 px-2 py-1.5 text-[11px] text-down" role="alert" data-testid="whatif-error">
                          {whatIfError}
                        </div>
                      )}
                      <Button variant="primary" onClick={() => void submitWhatIf()} disabled={whatIfBusy} data-testid="whatif-submit">
                        {whatIfBusy ? "Simulating…" : "Run hypothetical what-if"}
                      </Button>
                    </section>

                    {whatIfResult && (
                      <section className="flex flex-col gap-2 rounded border border-border bg-bg/50 p-3" data-testid="whatif-result">
                        <div className="flex items-center justify-between gap-2">
                          <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted">Hypothetical result</h4>
                          <Button size="sm" variant="ghost" onClick={() => csvDownload(`livetrader-whatif-${whatIfResult.instrumentId.split(":")[1]}-${whatIfResult.date}.csv`, [{ ...whatIfResult, notes: whatIfResult.notes.join(" | ") }])}>
                            <Download size={12} /> CSV
                          </Button>
                        </div>
                        <div className="rounded border border-warning/30 bg-warning/5 px-2 py-1 text-[10px] text-warning">Hypothetical replay using historical data. Hindsight simulation, not a track record.</div>
                        <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
                          <WiRow label="Direction" value={whatIfResult.direction.toUpperCase()} />
                          <WiRow label="Qty" value={`${fmtNum(whatIfResult.qty, 6)} units`} />
                          <WiRow label="Entry (next bar open + slip)" value={`${fmtPrice(whatIfResult.entryPrice, tick)} @ ${fmtTime(whatIfResult.entryTs, tz, true)} ${tzLab}`} />
                          <WiRow label="Exit" value={`${fmtPrice(whatIfResult.exitPrice, tick)} @ ${fmtTime(whatIfResult.exitTs, tz, true)} ${tzLab}`} />
                          <WiRow label="Bars held" value={String(whatIfResult.barsHeld)} />
                          <WiRow label="Exit reason" value={whatIfResult.exitReason} />
                          <WiRow label="Gross P&L" value={`${whatIfResult.grossPnl >= 0 ? "+" : "-"}$${Math.abs(whatIfResult.grossPnl).toFixed(2)}`} valueClass={whatIfResult.grossPnl >= 0 ? "text-up" : "text-down"} />
                          <WiRow label="Fees" value={`$${whatIfResult.fees.toFixed(2)} (${whatIfResult.feeBps} bps + comm)`} />
                          <WiRow label="Net P&L" value={`${whatIfResult.netPnl >= 0 ? "+" : "-"}$${Math.abs(whatIfResult.netPnl).toFixed(2)} (${whatIfResult.returnPct >= 0 ? "+" : ""}${whatIfResult.returnPct.toFixed(2)}%)`} valueClass={whatIfResult.netPnl >= 0 ? "text-up" : "text-down"} />
                          <WiRow label="MFE / MAE (from entry)" value={`${whatIfResult.mfePct >= 0 ? "+" : ""}${whatIfResult.mfePct.toFixed(2)}% / ${whatIfResult.maePct.toFixed(2)}%`} />
                          <WiRow label="Slippage applied" value={`${whatIfResult.slippageBps} bps`} />
                          <WiRow label="Entry / exit notional" value={`$${whatIfResult.entryNotional.toFixed(2)} → $${whatIfResult.exitNotional.toFixed(2)}`} />
                        </dl>
                        <ul className="list-disc space-y-0.5 pl-4 text-[10px] text-muted">
                          {whatIfResult.notes.map((n) => (
                            <li key={n}>{n}</li>
                          ))}
                        </ul>
                      </section>
                    )}

                    <section className="rounded border border-border bg-raised/20 p-3 text-[11px]">
                      <div className="flex items-center gap-2 text-muted">
                        <Lock size={13} />
                        <h4 className="font-semibold uppercase tracking-wider">Options what-if</h4>
                        <Badge tone="muted">disabled</Badge>
                      </div>
                      <p className="mt-1 text-[11px] leading-relaxed text-muted">
                        {whatIfResult?.optionsNote ?? "Options what-if is disabled: no licensed historical options-chain data is configured. Option prices are never synthesized."}
                      </p>
                    </section>
                    <p className="text-[10px] leading-relaxed text-muted">
                      Fixed-size per-trade results; no compounding, no leverage, no survivorship/selection claims. Results use conservative documented assumptions and are listed chronologically, never ranked by profit.
                    </p>
                  </>
                )}
              </div>
            )}

            {rightTab === "analysis" && (
              <AnalysisPanel
                instrumentId={recap.instrumentId}
                interval={recap.interval}
                instrument={inst}
                bars={visibleBars}
                quote={analysisQuote}
                snapshot={snapshot}
                technicals={technicals}
                forecasts={pointForecasts}
                forecastEnabled
                isReplay
                replayAsOf={anchorAsOf}
              />
            )}
          </div>
        </aside>
      )}
    </div>
  );
}

function WiRow({ label, value, valueClass }: { label: string; value: string; valueClass?: string }) {
  return (
    <div>
      <dt className="text-[10px] text-muted">{label}</dt>
      <dd className={cn("mono text-text", valueClass)}>{value}</dd>
    </div>
  );
}

function ReplaySetupSheet({
  setup,
  setSetup,
  availability,
  loadingAvailability,
  availabilityError,
  loadingRecap,
  recapError,
  dates,
  instrumentName,
  tz,
  onStart,
}: {
  setup: LoadedSetup;
  setSetup: (s: LoadedSetup) => void;
  availability?: RecapAvailability;
  loadingAvailability: boolean;
  availabilityError: string | null;
  loadingRecap: boolean;
  recapError: string | null;
  dates: Array<{ date: string; available: boolean; bars: number }>;
  instrumentName: string;
  tz: string;
  onStart: () => void;
}) {
  const symbol = setup.instrumentId.split(":")[1] ?? setup.instrumentId;
  const selectedInfo = availability?.dates.find((d) => d.date === setup.date);
  return (
    <div className="flex min-h-0 flex-1 items-start justify-center overflow-y-auto p-6" data-testid="replay-setup">
      <div className="w-full max-w-lg rounded-lg border border-border bg-surface p-5 shadow-xl">
        <div className="mb-1 flex items-center gap-2">
          <Badge tone="forecast">REPLAY / CHART RECAP</Badge>
          <h2 className="text-sm font-semibold text-text">Session setup</h2>
        </div>
        <p className="text-[11px] leading-relaxed text-muted">
          Reconstruct a prior session bar by bar with warm-up indicators, stored point-in-time forecasts, deterministic rule-triggered study events, and a what-if simulator. Replay runs entirely on loaded data — no live
          subscription is active for the replay pane. Hindsight simulation, not a track record.
        </p>

        <div className="mt-4 grid gap-3">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Instrument">
              <div className="flex h-[34px] items-center rounded border border-border bg-bg px-2.5 text-sm">
                <span className="mono font-semibold text-text">{symbol}</span>
                <span className="ml-2 truncate text-[11px] text-muted">{instrumentName}</span>
              </div>
            </Field>
            <Field label="Interval">
              <div className="flex gap-1 rounded border border-border bg-bg p-0.5">
                {(["1m", "5m"] as const).map((iv) => (
                  <button
                    key={iv}
                    type="button"
                    onClick={() => setSetup({ ...setup, interval: iv })}
                    aria-pressed={setup.interval === iv}
                    className={cn("flex-1 rounded px-2 py-1 text-xs font-semibold", setup.interval === iv ? "bg-accent/25 text-accent" : "text-muted hover:text-text")}
                    data-testid={`replay-interval-${iv}`}
                  >
                    {iv}
                  </button>
                ))}
              </div>
            </Field>
          </div>
          <Field label="Trading date (most recent completed sessions first-class; unavailable dates are disabled)">
            {loadingAvailability ? (
              <div className="flex items-center gap-2 text-xs text-muted">
                <Spinner /> Checking available sessions…
              </div>
            ) : availabilityError ? (
              <div className="rounded border border-down/40 bg-down/10 px-2 py-1.5 text-[11px] text-down">Could not load available dates: {availabilityError}</div>
            ) : (
              <select value={setup.date} onChange={(e) => setSetup({ ...setup, date: e.target.value })} className={inputClass} data-testid="replay-date" aria-label="Replay date">
                {dates.length === 0 && <option value="">No sessions available</option>}
                {[...dates].reverse().map((d) => (
                  <option key={d.date} value={d.date}>
                    {d.date} · {d.bars} bars ({setup.interval})
                  </option>
                ))}
              </select>
            )}
            <span className="text-[10px] text-muted">
              Default: most recent completed regular session with data ({availability?.defaultDate ?? "—"}). Crypto uses UTC calendar days (24-hour session). Sessions run in {tz}.
            </span>
          </Field>
          <Field label="Session coverage" hint="Regular session only in v1. Extended-hours replay coverage is not available; the API accepts regular/extended/all but loads regular bars.">
            <select value="regular" disabled className={inputClass}>
              <option value="regular">Regular session (RTH)</option>
            </select>
          </Field>
          {recapError && (
            <div className="rounded border border-down/40 bg-down/10 px-2.5 py-2 text-[11px] text-down" role="alert" data-testid="replay-setup-error">
              {recapError}
            </div>
          )}
          {selectedInfo && (
            <div className="rounded border border-border bg-bg/50 px-2.5 py-2 text-[11px] text-muted">
              Selected: <span className="mono text-text">{setup.date}</span> · {setup.interval} · {selectedInfo.bars} bars{symbol ? ` · ${symbol}` : ""}. Warm-up bars are loaded from prior history so indicators are valid at the first visible bar.
            </div>
          )}
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] text-muted">Starts paused 15 minutes into the session. Space play/pause · ←/→ step · L Go Live.</span>
            <Button variant="primary" onClick={onStart} disabled={loadingRecap || loadingAvailability || !setup.date} data-testid="replay-start">
              {loadingRecap ? "Loading…" : "Start replay"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
