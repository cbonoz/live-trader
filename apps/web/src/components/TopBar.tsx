import { useQuery } from "@tanstack/react-query";
import { Bell, ChevronDown, CircleQuestionMark, PanelRight, Search, Settings, Wifi, WifiOff } from "lucide-react";
import type { AppStatus, Instrument, SessionInfo } from "@livetrader/contracts";
import { apiGet } from "../lib/api";
import { cn, fmtClockShort, fmtTime, tzLabelShort, tzForInstrument } from "../lib/format";
import { useMarket, useNow } from "../lib/hooks";
import { useWorkspace } from "../state/workspace";
import { Badge, IconButton } from "./ui";

export function useAppStatus() {
  return useQuery<AppStatus>({ queryKey: ["status"], queryFn: () => apiGet<AppStatus>("/api/v1/status"), refetchInterval: 15_000 });
}

export function useInstrument(id: string | null) {
  return useQuery<{ instrument: Instrument; session: SessionInfo; entitlement: AppStatus["provider"]["entitlement"] }>({
    queryKey: ["instrument", id],
    queryFn: () => apiGet(`/api/v1/instruments/${encodeURIComponent(id!)}`),
    enabled: Boolean(id),
    staleTime: 60_000,
  });
}

export function TopBar() {
  const { focusedInstrumentId, mode, setMode, openPalette, openSettings, alertsOpen, setAlertsOpen, unreadAlerts, rightRailOpen, setRightRailOpen } = useWorkspace();
  const statusQ = useAppStatus();
  const instrumentQ = useInstrument(focusedInstrumentId);
  const connection = useMarket((s) => s.connection);
  const liveSession = useMarket((s) => s.sessions[focusedInstrumentId]);
  const lastMessageAt = useMarket((s) => s.lastMessageAt);
  const now = useNow(1000);
  const status = statusQ.data;
  const instrument = instrumentQ.data?.instrument;
  const session = mode === "replay" ? null : (liveSession ?? instrumentQ.data?.session ?? null);
  const symbol = instrument?.symbol ?? focusedInstrumentId.split(":")[1] ?? "—";
  const tz = tzForInstrument(instrument);
  const tzLab = tzLabelShort(instrument);

  let statusPill: { text: string; tone: "up" | "warning" | "muted" | "info" | "accent" | "forecast" };
  if (mode === "replay") {
    statusPill = { text: "REPLAY", tone: "forecast" };
  } else if (!session) {
    statusPill = { text: "LOADING", tone: "muted" };
  } else if (session.phase === "open") {
    statusPill = { text: "OPEN", tone: "up" };
  } else if (session.phase === "24/7") {
    statusPill = { text: "24/7", tone: "info" };
  } else if (session.phase === "pre") {
    statusPill = { text: "PRE-MARKET", tone: "warning" };
  } else if (session.phase === "post") {
    statusPill = { text: "AFTER-HOURS", tone: "warning" };
  } else {
    statusPill = { text: "CLOSED", tone: "muted" };
  }

  const provider = status?.provider;
  const isDemo = provider?.providerId === "demo";
  const feedLabel = provider?.feedLabel ?? (isDemo ? "Simulated demo data" : "Market data");
  const connText = connection === "connected" ? "Connected" : connection === "reconnecting" ? "Reconnecting" : connection === "connecting" ? "Connecting…" : "Disconnected";
  const connTone = connection === "connected" ? "text-up" : connection === "disconnected" ? "text-down" : "text-warning";

  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-surface px-3" role="banner">
      <div className="flex items-center gap-2 pr-1">
        <div className="flex h-7 w-7 items-center justify-center rounded border border-accent/40 bg-accent/15 text-xs font-bold text-accent" aria-hidden="true">
          LT
        </div>
        <div className="hidden leading-tight sm:block">
          <div className="text-[13px] font-semibold tracking-wide text-text">LiveTrader</div>
          <div className="text-[10px] text-muted">personal research terminal</div>
        </div>
      </div>

      <button
        type="button"
        onClick={() => openPalette("focus")}
        className="flex h-8 items-center gap-1.5 rounded border border-border bg-raised px-2.5 text-sm font-semibold text-text hover:border-border-strong"
        title={`Change symbol (current ${symbol})`}
        data-testid="symbol-switcher"
      >
        <span className="mono">{symbol}</span>
        <span className="sr-only">Change symbol (current {symbol})</span>
        <ChevronDown size={14} className="text-muted" aria-hidden="true" />
      </button>

      <button
        type="button"
        onClick={() => openPalette("focus")}
        className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded border border-border bg-bg px-2.5 text-left text-xs text-muted hover:border-border-strong md:max-w-xs"
        title="Search symbols"
        data-testid="search-trigger"
      >
        <Search size={13} aria-hidden="true" />
        <span className="truncate">Search symbols…</span>
        <kbd className="ml-auto hidden rounded border border-border bg-raised px-1.5 py-0.5 font-mono text-[10px] text-muted sm:inline">⌘K</kbd>
      </button>

      <div className="ml-auto flex items-center gap-2">
        <div className="hidden items-center gap-2 md:flex" aria-live="polite">
          <Badge tone={mode === "replay" ? "forecast" : statusPill.tone} data-testid="market-status-pill">
            {statusPill.text}
          </Badge>
          {mode === "live" && session && (session.phase === "closed" || session.phase === "pre" || session.phase === "post") && session.nextOpen != null && (
            <span className="mono text-[11px] text-muted" data-testid="next-open-countdown">
              {session.phase === "closed" ? "closed" : session.phase} · opens in {fmtClockShort(session.nextOpen - now)}
            </span>
          )}
          {mode === "live" && session?.phase === "open" && session.nextClose != null && (
            <span className="mono hidden text-[11px] text-muted lg:inline">closes {fmtTime(session.nextClose, tz)} {tzLab}</span>
          )}
        </div>

        {mode === "live" && (
          <Badge tone={isDemo ? "warning" : "info"} title={provider?.entitlement.attribution ?? ""} data-testid="data-freshness-pill">
            {isDemo ? "DEMO · SIMULATED" : feedLabel}
          </Badge>
        )}

        <span className={cn("hidden items-center gap-1.5 text-[11px] xl:inline-flex", connTone)} title={lastMessageAt ? `Last message ${fmtTime(lastMessageAt, tz, true)} ${tzLab}` : "No messages yet"}>
          {connection === "connected" ? <Wifi size={13} /> : <WifiOff size={13} />}
          <span data-testid="connection-status">{connText}</span>
        </span>

        <button
          type="button"
          onClick={() => setMode(mode === "replay" ? "live" : "replay")}
          className={cn(
            "h-8 rounded border px-3 text-xs font-semibold transition-colors",
            mode === "replay" ? "border-accent/60 bg-accent/20 text-accent hover:bg-accent/30" : "border-border bg-raised text-text hover:border-border-strong",
          )}
          title={mode === "replay" ? "Exit replay and return to live focus (L)" : "Open Chart Recap replay (R)"}
          data-testid="replay-toggle"
        >
          {mode === "replay" ? "Go Live" : "Replay"}
        </button>

        <div className="relative">
          <IconButton label="Alerts" onClick={() => setAlertsOpen(!alertsOpen)} active={alertsOpen} data-testid="alerts-bell">
            <Bell size={16} />
          </IconButton>
          {unreadAlerts > 0 && (
            <span className="pointer-events-none absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-down px-1 text-[10px] font-bold text-[#0B0F14]" aria-label={`${unreadAlerts} unread alerts`}>
              {unreadAlerts > 9 ? "9+" : unreadAlerts}
            </span>
          )}
        </div>
        <IconButton label="Settings, data licenses & shortcuts" onClick={() => openSettings("licenses")} data-testid="settings-button">
          <Settings size={16} />
        </IconButton>
        <IconButton label="Toggle insight rail" onClick={() => setRightRailOpen(!rightRailOpen)} active={rightRailOpen} className="hidden lg:inline-flex">
          <PanelRight size={16} />
        </IconButton>
        <IconButton label="About this tool & disclosures" onClick={() => openSettings("about")} className="hidden md:inline-flex">
          <CircleQuestionMark size={16} />
        </IconButton>
      </div>
    </header>
  );
}
