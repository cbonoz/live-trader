import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, PanelRight } from "lucide-react";
import type { AlertEvent, Bar, Forecast, IndicatorSnapshotMessage, Layout as ServerLayout, SessionInfo, Watchlist as ServerWatchlist } from "@livetrader/contracts";
import { INTERVAL_MS } from "@livetrader/contracts";
import { apiGet, apiSend } from "./lib/api";
import { marketClient } from "./lib/marketClient";
import { isTypingTarget, useMarket } from "./lib/hooks";
import { fromServerLayout, layoutToPut, useWorkspace, type RightTab } from "./state/workspace";
import { TopBar } from "./components/TopBar";
import { Watchlist } from "./components/Watchlist";
import { QuoteHeader } from "./components/QuoteHeader";
import { ChartPanel, MultiChartGrid } from "./components/ChartPanel";
import { ForecastTab } from "./components/ForecastTab";
import { TechnicalsTab } from "./components/TechnicalsTab";
import { AnalysisTab } from "./components/AnalysisTab";
import { ReplayWorkspace } from "./components/ReplayWorkspace";
import { StatusStrip } from "./components/StatusStrip";
import { CommandPalette } from "./components/CommandPalette";
import { AlertsDrawer } from "./components/AlertsDrawer";
import { IndicatorManager } from "./components/IndicatorManager";
import { SettingsModal } from "./components/SettingsModal";
import { FirstRunModal } from "./components/FirstRunModal";
import { ModelCardModal } from "./components/ModelCardModal";
import { Toasts } from "./components/Toasts";
import { Tabs, IconButton } from "./components/ui";

const INTERVALS = ["1m", "5m", "15m", "1h", "1d"] as const;
const RIGHT_TABS: RightTab[] = ["forecast", "analysis", "technicals", "recap", "whatif"];

export default function App() {
  const focusedInstrumentId = useWorkspace((s) => s.focusedInstrumentId);
  const interval = useWorkspace((s) => s.interval);
  const mode = useWorkspace((s) => s.mode);
  const rightTab = useWorkspace((s) => s.rightTab);
  const layout = useWorkspace((s) => s.layout);
  const rightRailOpen = useWorkspace((s) => s.rightRailOpen);
  const multiChart = useWorkspace((s) => s.multiChart);
  const colorBlindMode = useWorkspace((s) => s.colorBlindMode);
  const firstRunAck = useWorkspace((s) => s.firstRunAck);
  const alertsOpen = useWorkspace((s) => s.alertsOpen);
  const watchlist = useWorkspace((s) => s.watchlist);
  const connection = useMarket((s) => s.connection);
  const lastError = useMarket((s) => s.lastError);
  const queryClient = useQueryClient();
  const bootRef = useRef(false);

  /* --------------------------- colorblind + URL sync --------------------------- */
  useEffect(() => {
    document.documentElement.dataset.colorblind = colorBlindMode ? "true" : "false";
  }, [colorBlindMode]);

  useEffect(() => {
    if (bootRef.current) return;
    bootRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const sym = params.get("symbol");
    const iv = params.get("interval");
    const m = params.get("mode");
    const tab = params.get("tab");
    if (sym && /^(us_equity|crypto_spot):[A-Z0-9][A-Z0-9.-]{0,15}$/.test(sym)) useWorkspace.getState().setFocused(sym);
    if (iv && (INTERVALS as readonly string[]).includes(iv)) useWorkspace.getState().setInterval(iv as (typeof INTERVALS)[number]);
    if (m === "replay") useWorkspace.getState().setMode("replay");
    if (tab && RIGHT_TABS.includes(tab as RightTab)) useWorkspace.getState().setRightTab(tab as RightTab);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    params.set("symbol", focusedInstrumentId);
    params.set("interval", interval);
    params.set("mode", mode);
    const next = `${window.location.pathname}?${params.toString()}`;
    if (`${window.location.pathname}${window.location.search}` !== next) window.history.replaceState(null, "", next);
  }, [focusedInstrumentId, interval, mode]);

  /* ------------------------------ server workspace boot ------------------------------ */
  const watchlistsQ = useQuery<ServerWatchlist[]>({ queryKey: ["watchlists"], queryFn: () => apiGet("/api/v1/watchlists"), staleTime: 30_000 });
  useEffect(() => {
    const wl = watchlistsQ.data?.find((w) => w.id === "default") ?? watchlistsQ.data?.[0];
    if (wl && wl.items.length && !watchlistInitRef.current) {
      watchlistInitRef.current = true;
      useWorkspace.getState().setWatchlist(wl.items);
      useWorkspace.getState().setWatchlistSort(wl.sort);
    }
  }, [watchlistsQ.dataUpdatedAt]);
  const watchlistInitRef = useRef(false);

  const serverLayoutQ = useQuery<ServerLayout>({ queryKey: ["layout", "default"], queryFn: () => apiGet("/api/v1/layouts/default"), staleTime: 30_000 });
  const layoutInitRef = useRef(false);
  useEffect(() => {
    if (serverLayoutQ.data && !layoutInitRef.current) {
      layoutInitRef.current = true;
      // Server layout is the saved workspace default; it overrides the local persisted copy on boot.
      useWorkspace.getState().setLayout(fromServerLayout(serverLayoutQ.data));
    }
  }, [serverLayoutQ.dataUpdatedAt]);

  const layoutPersistRef = useRef(false);
  useEffect(() => {
    if (!layoutPersistRef.current) {
      layoutPersistRef.current = true;
      return;
    }
    const t = setTimeout(() => {
      apiSend("PUT", "/api/v1/layouts/default", layoutToPut(layout))
        .then((saved) => queryClient.setQueryData(["layout", "default"], saved))
        .catch(() => {});
    }, 500);
    return () => clearTimeout(t);
  }, [layout, queryClient]);

  /* ---------------------------- websocket lifecycle ---------------------------- */
  useEffect(() => {
    marketClient.connect();
    return () => {
      marketClient.disconnect();
    };
  }, []);

  useEffect(() => {
    if (mode === "live") marketClient.setFocus(focusedInstrumentId, interval);
    else marketClient.setFocus(null, interval);
  }, [focusedInstrumentId, interval, mode, connection]);

  useEffect(() => {
    marketClient.setWatchlist(watchlist);
  }, [watchlist, connection]);

  /* ----------------------- global WS-driven cache refreshes ----------------------- */
  useEffect(() => {
    let forecastTimer: ReturnType<typeof setTimeout> | null = null;
    let techTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleForecastRefresh = (instrumentId: string, iv: string) => {
      const st = useWorkspace.getState();
      if (st.mode !== "live" || st.focusedInstrumentId !== instrumentId || st.interval !== iv) return;
      if (forecastTimer) clearTimeout(forecastTimer);
      forecastTimer = setTimeout(() => {
        void queryClient.invalidateQueries({ queryKey: ["forecast", instrumentId, iv] });
      }, 350);
    };
    const scheduleTechRefresh = (instrumentId: string, iv: string) => {
      const st = useWorkspace.getState();
      if (st.mode !== "live" || st.focusedInstrumentId !== instrumentId || st.interval !== iv) return;
      if (techTimer) clearTimeout(techTimer);
      techTimer = setTimeout(() => {
        void queryClient.invalidateQueries({ queryKey: ["technicals", instrumentId, iv] });
        void queryClient.invalidateQueries({ queryKey: ["indicators", instrumentId, iv] });
      }, 250);
    };
    const offForecast = marketClient.on("forecast", (f: Forecast) => scheduleForecastRefresh(f.instrumentId, f.interval));
    const offIndicators = marketClient.on("indicators", (s: IndicatorSnapshotMessage) => scheduleTechRefresh(s.instrumentId, s.interval));
    const offBarClose = marketClient.on("bar_close", (d: { instrumentId: string; interval: string }) => {
      if (d.interval === "1m" || d.interval === "5m") {
        // REST forecast refetch is the source of READ/cards consistency; forecast frames also update the store.
      }
    });
    const offAlert = marketClient.on("alert_event", (ev: AlertEvent) => {
      const st = useWorkspace.getState();
      const sym = ev.instrumentId.split(":")[1] ?? ev.instrumentId;
      st.pushToast({ kind: "warning", title: `Alert triggered · ${sym}`, message: ev.message });
      if (!st.alertsOpen) st.setUnreadAlerts((n) => n + 1);
      void queryClient.invalidateQueries({ queryKey: ["alerts"] });
      void queryClient.invalidateQueries({ queryKey: ["alertEvents"] });
      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        try {
          const n = new Notification(`LiveTrader alert · ${sym}`, { body: ev.message, tag: ev.id });
          n.onclick = () => {
            window.focus();
            useWorkspace.getState().setAlertsOpen(true);
          };
        } catch {
          // browser notification failure must never affect in-app alerts
        }
      }
    });
    const offError = marketClient.on("frame_error", (e: { code: string; message: string }) => {
      const st = useWorkspace.getState();
      if (e.code === "PROVIDER_ERROR") {
        st.pushToast({ kind: "warning", title: "Provider error", message: e.message });
      }
    });
    return () => {
      offForecast();
      offIndicators();
      offBarClose();
      offAlert();
      offError();
      if (forecastTimer) clearTimeout(forecastTimer);
      if (techTimer) clearTimeout(techTimer);
    };
  }, [queryClient]);

  useEffect(() => {
    if (alertsOpen) useWorkspace.getState().setUnreadAlerts(0);
  }, [alertsOpen]);

  /* ------------------------------- shortcuts ------------------------------- */
  useEffect(() => {
    const hop = (delta: 1 | -1) => {
      const st = useWorkspace.getState();
      const list = st.watchlist;
      if (!list.length) return;
      const idx = list.indexOf(st.focusedInstrumentId);
      const next = idx < 0 ? (delta > 0 ? 0 : list.length - 1) : (idx + delta + list.length) % list.length;
      st.setFocused(list[next]!);
    };
    const onKey = (e: KeyboardEvent) => {
      const st = useWorkspace.getState();
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        st.openPalette("focus");
        return;
      }
      if (isTypingTarget(e.target)) return;
      if (st.paletteOpen || st.settingsOpen || st.alertsOpen || st.indicatorManagerOpen || st.modelCardOpen || !st.firstRunAck) return;
      if (e.metaKey || e.ctrlKey) return;
      const key = e.key;
      if (key === "[" || (e.altKey && key === "ArrowUp")) {
        e.preventDefault();
        hop(-1);
        return;
      }
      if (key === "]" || (e.altKey && key === "ArrowDown")) {
        e.preventDefault();
        hop(1);
        return;
      }
      if (e.altKey) return;
      if (st.mode === "live" && key >= "1" && key <= "5") {
        e.preventDefault();
        st.setInterval(INTERVALS[Number(key) - 1]!);
        return;
      }
      const k = key.toLowerCase();
      if (k === "g" && st.mode === "live") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent("lt-go-latest"));
      } else if (k === "r" && st.mode === "live") {
        e.preventDefault();
        st.setMode("replay");
      } else if (k === "l" && st.mode === "replay") {
        e.preventDefault();
        st.setMode("live");
      } else if (k === "f") {
        e.preventDefault();
        st.setLayout({ showForecastCone: !st.layout.showForecastCone });
      } else if (k === "a") {
        e.preventDefault();
        st.setAlertsOpen(!st.alertsOpen);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Keep screen-reader announcements for mode changes meaningful.
  useEffect(() => {
    document.title = `LiveTrader · ${focusedInstrumentId.split(":")[1] ?? ""} · ${mode === "replay" ? "Replay" : "Live"} · ${interval}`;
  }, [focusedInstrumentId, interval, mode]);

  const railTab: "forecast" | "analysis" | "technicals" = rightTab === "technicals" || rightTab === "analysis" ? rightTab : "forecast";

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-bg text-text" data-testid="app-shell">
      <TopBar />
      {lastError && (
        <div className="flex items-center gap-2 border-b border-warning/30 bg-warning/10 px-3 py-1.5 text-[11px] text-warning" role="alert" data-testid="global-error-banner">
          <AlertTriangle size={13} />
          <span className="truncate">Connection/provider message: {lastError}</span>
          <span className="ml-auto hidden text-muted md:inline">No silent fallback is performed. Check Settings → Data &amp; Licenses for entitlement details.</span>
        </div>
      )}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface/80 px-3 py-1 text-[11px] text-muted lg:hidden">
        <span>Full tooling is designed for desktop widths (≥1024px). Showing a focused view.</span>
        <IconButton label="Toggle insight rail" onClick={() => useWorkspace.getState().setRightRailOpen(!rightRailOpen)}>
          <PanelRight size={14} />
        </IconButton>
      </div>

      <div className="flex min-h-0 flex-1">
        <Watchlist />
        {mode === "replay" ? (
          <ReplayWorkspace />
        ) : (
          <>
            <main className="flex min-w-0 flex-1 flex-col">
              <QuoteHeader />
              <div className="min-h-0 flex-1">
                {multiChart ? <MultiChartGrid /> : <ChartPanel key={`${focusedInstrumentId}|${interval}`} />}
              </div>
            </main>
            {rightRailOpen && (
              <aside className="hidden w-[364px] shrink-0 flex-col border-l border-border bg-surface lg:flex" aria-label="Insight rail" data-testid="insight-rail">
                <div className="shrink-0 border-b border-border p-2">
                  <Tabs<"forecast" | "analysis" | "technicals">
                    tabs={[
                      { id: "forecast", label: "Forecast" },
                      { id: "analysis", label: "Analysis" },
                      { id: "technicals", label: "Technicals" },
                    ]}
                    value={railTab}
                    onChange={(t) => useWorkspace.getState().setRightTab(t)}
                  />
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto" role="tabpanel">
                  {railTab === "forecast" && <ForecastTab />}
                  {railTab === "analysis" && <AnalysisTab />}
                  {railTab === "technicals" && <TechnicalsTab />}
                </div>
              </aside>
            )}
          </>
        )}
      </div>
      <StatusStrip />

      <CommandPalette />
      <AlertsDrawer />
      <IndicatorManager />
      <SettingsModal />
      <ModelCardModal />
      {!firstRunAck && <FirstRunModal />}
      <Toasts />
    </div>
  );
}
