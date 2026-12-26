import { Database, Eye, Keyboard, ShieldCheck } from "lucide-react";
import { apiGet } from "../lib/api";
import { useQuery } from "@tanstack/react-query";
import type { AppStatus } from "@livetrader/contracts";
import { cn } from "../lib/format";
import { useWorkspace } from "../state/workspace";
import { Badge, Button, Modal, Toggle } from "./ui";
import { useAppStatus } from "./TopBar";

const SHORTCUTS: Array<{ keys: string; action: string }> = [
  { keys: "⌘K / Ctrl+K", action: "Open symbol search command palette" },
  { keys: "[ / ] or Alt+↑ / Alt+↓", action: "Previous / next watchlist instrument" },
  { keys: "1 – 5", action: "Switch timeframe: 1m, 5m, 15m, 1h, 1d" },
  { keys: "G", action: "Jump chart to latest bar" },
  { keys: "R", action: "Enter Chart Recap replay" },
  { keys: "L", action: "Leave replay / Go Live" },
  { keys: "F", action: "Toggle forecast cone on chart" },
  { keys: "A", action: "Open / close alerts drawer" },
  { keys: "Esc", action: "Close modal / palette / cancel drawing tool" },
  { keys: "Space (replay)", action: "Play / pause replay" },
  { keys: "← / → (replay, paused)", action: "Step one replay bar backward / forward" },
  { keys: "Delete (drawing edit)", action: "Delete selected drawing" },
  { keys: "Arrow keys (drawing edit)", action: "Nudge selected drawing (Shift = 10×)" },
];

export function SettingsModal() {
  const open = useWorkspace((s) => s.settingsOpen);
  const tab = useWorkspace((s) => s.settingsTab);
  const close = useWorkspace((s) => s.closeSettings);
  const openSettings = useWorkspace((s) => s.openSettings);
  const colorBlindMode = useWorkspace((s) => s.colorBlindMode);
  const toggleColorBlind = useWorkspace((s) => s.toggleColorBlind);
  const statusQ = useAppStatus();
  const status = statusQ.data;

  return (
    <Modal open={open} onClose={close} title="Settings & disclosures" subtitle="Personal, local-first research tool · single owner workspace" width="max-w-2xl" testId="settings-modal">
      <div role="tablist" className="mb-4 flex gap-1 rounded-md border border-border bg-bg p-0.5" aria-label="Settings sections">
        {[
          { id: "licenses" as const, label: "Data & Licenses", icon: <Database size={13} /> },
          { id: "shortcuts" as const, label: "Keyboard Shortcuts", icon: <Keyboard size={13} /> },
          { id: "about" as const, label: "About & Disclosures", icon: <ShieldCheck size={13} /> },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => openSettings(t.id)}
            className={cn("flex flex-1 items-center justify-center gap-1.5 rounded px-2 py-1.5 text-xs font-medium", tab === t.id ? "bg-raised text-text" : "text-muted hover:text-text")}
            data-testid={`settings-tab-${t.id}`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {tab === "licenses" && (
        <div className="flex flex-col gap-3 text-xs" data-testid="data-licenses">
          {statusQ.isLoading || !status ? (
            <div className="text-muted">Loading provider status…</div>
          ) : (
            <>
              <section className="rounded border border-border bg-raised/30 p-3">
                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <h3 className="text-[11px] font-semibold uppercase tracking-wider text-muted">Active data provider</h3>
                  <Badge tone={status.mode === "demo" ? "warning" : "info"}>{status.mode === "demo" ? "DEMO" : "LIVE API"}</Badge>
                  <Badge tone={status.provider.connected ? "up" : "down"}>{status.provider.connected ? "connected" : "disconnected"}</Badge>
                </div>
                <dl className="grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2">
                  <Row label="Provider" value={status.provider.entitlement.name} />
                  <Row label="Exact feed / entitlement" value={<span data-testid="entitlement-feed-label">{status.provider.feedLabel}</span>} />
                  <Row label="Exchanges" value={status.provider.entitlement.exchanges} />
                  <Row label="Real-time" value={status.provider.entitlement.realtime ? "Yes" : "No — simulated demo"} />
                  <Row label="Consolidated NBBO" value={status.provider.entitlement.consolidated ? "Yes (SIP)" : "No — single venue / not consolidated"} />
                  <Row label="Delay" value={status.provider.entitlement.delayMinutes === 0 ? "0 min (live or simulated)" : `${status.provider.entitlement.delayMinutes} min`} />
                  <Row label="Extended hours" value={status.provider.entitlement.extendedHours ? "Entitled" : "Not entitled — regular session only in v1"} />
                  <Row label="Stock WebSocket symbol limit" value={status.provider.entitlement.maxWsSymbols == null ? "Unlimited" : String(status.provider.entitlement.maxWsSymbols)} />
                  <Row label="Crypto" value={status.provider.entitlement.crypto ? "Supported (24/7)" : "Not supported"} />
                  <Row label="Freshness tag" value={status.provider.freshness} />
                  <Row label="Server clock (UTC)" value={new Date(status.serverTime).toISOString()} />
                  <Row label="App timezone" value={status.appTimezone} />
                </dl>
                <div className="mt-2 rounded border border-border bg-bg/60 p-2">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-muted">Attribution</div>
                  <div className="mt-0.5 text-text/90">{status.provider.entitlement.attribution}</div>
                </div>
              </section>

              <section className="rounded border border-warning/30 bg-warning/5 p-3">
                <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-warning">Entitlement limits & honest labeling</h3>
                <ul className="list-disc space-y-1 pl-4 text-muted">
                  {status.provider.entitlement.limitations.map((l) => (
                    <li key={l}>{l}</li>
                  ))}
                  <li>
                    Alpaca Basic is <span className="text-text">IEX-only real-time</span> (a single venue, roughly ~2% of consolidated volume). It is labeled “Real-time · IEX only” everywhere and is not a consolidated
                    NBBO tape. Alpaca Algo Trader Plus ($99/mo) unlocks SIP (all US exchanges), unlimited WebSocket symbols, and non-delayed SIP history; the UI label flips to “Real-time · SIP (all US exchanges)” once
                    the adapter feed is switched.
                  </li>
                  <li>We do not blend delayed SIP history/volumes into the IEX live candle series; live and historical bars use the same declared feed.</li>
                  <li>
                    Tiingo Starter was verified separately (24x5 consolidated <em>derived</em> reference prices, deep EOD history, crypto REST/WS; free caps 50 req/hr, 1,000/day, 500 symbols/month, 1 GB/month). It is
                    documented in ADR 0002 but <span className="text-text">not wired as a primary adapter in v1</span>; its key stays server-side and unused.
                  </li>
                </ul>
              </section>

              <section className="rounded border border-border bg-raised/30 p-3">
                <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">Personal-use license notes</h3>
                <p className="leading-relaxed text-muted">
                  This is a single-owner, local-first research tool. Vendor data is for your own display/analysis only — do not redistribute feeds or expose raw vendor data to third parties. Secrets live only in the
                  server environment (<span className="mono text-text/90">.env</span>, gitignored; the web client never receives keys). The app binds <span className="mono text-text/90">127.0.0.1</span> by default.
                  Remote access requires a private overlay network (Tailscale/WireGuard) or an authenticated HTTPS reverse proxy — do not expose it unauthenticated to the public internet. Making this multi-user or public
                  would require new data licenses, auth/authorization, and legal review.
                </p>
              </section>

              <section className="rounded border border-border bg-raised/30 p-3">
                <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">Configuration & ML status (names only — no values shown)</h3>
                <div className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2 text-muted">
                  <Row label="Forecasts enabled" value={status.forecastEnabled ? "yes" : "no"} />
                  <Row label="Intrabar refresh" value={status.forecastIntrabarEnabled ? "on (preliminary)" : "off (finalized bars only)"} />
                  <Row label="Forecast model mode" value={status.mlService.mode} />
                  <Row label="ML sidecar configured" value={status.mlService.configured ? `yes · reachable: ${String(status.mlService.reachable)}` : "no — in-server baseline only"} />
                  <Row label="Default instrument" value={status.defaultInstrument} />
                </div>
                <p className="mt-2 text-[10px] text-muted">
                  Server-side env names: <span className="mono">HOST, PORT, APP_TIMEZONE, MARKET_DATA_PROVIDER, ALPACA_ENDPOINT, ALPACA_DATA_ENDPOINT, ALPACA_API_KEY, ALPACA_API_SECRET, DATABASE_URL, ML_SERVICE_URL, FORECAST_ENABLED, FORECAST_INTRABAR_ENABLED, DEMO_SEED, DEFAULT_INSTRUMENT, DEFAULT_WATCHLIST</span>.
                  Credential values are never displayed, logged, or included in client bundles.
                </p>
              </section>
            </>
          )}
        </div>
      )}

      {tab === "shortcuts" && (
        <div className="flex flex-col gap-3 text-xs" data-testid="shortcuts-list">
          <label className="flex items-center justify-between gap-3 rounded border border-border bg-raised/30 px-3 py-2">
            <span className="flex items-center gap-2 text-text">
              <Eye size={14} className="text-muted" /> Color-vision-deficiency mode (blue / orange)
            </span>
            <Toggle checked={colorBlindMode} onChange={toggleColorBlind} label="Color-vision-deficiency mode" />
          </label>
          <div className="overflow-hidden rounded border border-border">
            <table className="w-full text-left text-xs">
              <thead className="bg-raised/60 text-[10px] uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-3 py-2">Shortcut</th>
                  <th className="px-3 py-2">Action</th>
                </tr>
              </thead>
              <tbody>
                {SHORTCUTS.map((s) => (
                  <tr key={s.keys} className="border-t border-border/60">
                    <td className="whitespace-nowrap px-3 py-1.5">
                      {s.keys.split(" or ").map((part, idx) => (
                        <span key={part}>
                          {idx > 0 && <span className="text-muted"> or </span>}
                          <kbd className="mono rounded border border-border bg-bg px-1.5 py-0.5 text-[11px] text-text">{part}</kbd>
                        </span>
                      ))}
                    </td>
                    <td className="px-3 py-1.5 text-muted">{s.action}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-muted">Shortcuts never fire while you are typing in an input, select, or textarea. This is an analysis-only app: there is no order placement and no broker connection.</p>
        </div>
      )}

      {tab === "about" && (
        <div className="flex flex-col gap-3 text-xs leading-relaxed text-muted" data-testid="about-disclosures">
          <section className="rounded border border-border bg-raised/30 p-3">
            <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">What this tool is</h3>
            <p>
              LiveTrader is a personal, single-owner, local-first active-trading <span className="text-text">research workbench</span>: live charting, 24 deterministic indicators, probabilistic short-horizon forecasts,
              deterministic Chart Recap replay with what-if analysis, and server-side alerts. One workspace, one local owner, no signup/login, billing, or multi-tenant features.
            </p>
          </section>
          <section className="rounded border border-warning/30 bg-warning/5 p-3">
            <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-warning">Not investment advice · analysis only</h3>
            <ul className="list-disc space-y-1 pl-4">
              <li>Decision-support, charting, forecasting, and replay analysis only. <span className="text-text">No broker connection, order placement, or real-money execution exists</span>, and there is no in-app trading simulator. Any trades you place elsewhere are your own responsibility.</li>
              <li>Forecasts are probabilistic estimates from finalized bars and can be wrong. They are experimental/educational and never a guarantee, recommendation, “signal”, or promise of returns. Model performance varies; see Track record & model card.</li>
              <li>Primary text output (READ, technicals lines, alert messages, what-if summaries) is deterministic and computed from structured values. No LLM generates numeric forecasts or commentary. Optional LLM narration is not implemented.</li>
              <li>Replay and what-if are hindsight simulations using historical data — not a track record. Entries occur at the next bar's open plus slippage; options what-if is disabled because no licensed historical options-chain data is configured and prices are never synthesized.</li>
              <li>Demo Mode is a simulated data source (seeded prices on a virtual clock) for testing/offline use and is never labeled live; it is not a statement about the analysis being a demo.</li>
              <li>Data may be real-time single-venue (IEX only), delayed, closed, stale, or simulated — always check the badge in the top bar and Data & Licenses.</li>
            </ul>
          </section>
          <section className="rounded border border-border bg-raised/30 p-3">
            <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">Known limitations (v1)</h3>
            <ul className="list-disc space-y-1 pl-4">
              <li>Alpaca Basic provides IEX-only real-time equities; free/delayed single-venue feeds are not a substitute for consolidated NBBO for live execution decisions. Crypto is 24/7 via Alpaca.</li>
              <li>Extended-hours charts are not shown; equity forecasts and analysis are regular-session only. Unscheduled exchange closures (e.g., days of mourning) are not in the calendar.</li>
              <li>Multi-chart mode streams the focused pane live and polls secondary panes at ~1 Hz without full subscriptions; secondary panes are read-only. Multi-chart draws/overlays are shared from the main layout.</li>
              <li>Browser notifications are optional and permission-gated; without permission alerts remain in-app with a persistent trigger log. No email/SMS/push service exists.</li>
              <li>Single-process in-memory indexing supports one local owner. Redis/worker splitting is intentionally absent.</li>
            </ul>
          </section>
          <section className="rounded border border-border bg-raised/30 p-3">
            <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">Attribution & independence</h3>
            <p>
              Charting by TradingView <a href="https://www.tradingview.com/lightweight-charts/" target="_blank" rel="noreferrer" className="text-accent underline">Lightweight Charts™</a> (Apache-2.0), with attribution logo enabled.
              Market data by Alpaca (IEX feed on Basic plan) when configured. Built for personal use; not affiliated with TradingView, any exchange, or the Reddit author who inspired the product brief. Do not copy third-party branding or trade dress.
            </p>
          </section>
          <p className="text-[10px] text-muted">Personal research tool. Not investment advice. Forecasts are probabilistic and may be wrong.</p>
        </div>
      )}

      <div className="mt-4 flex justify-end">
        <Button onClick={close}>Done</Button>
      </div>
    </Modal>
  );
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-[10px] text-muted">{label}</dt>
      <dd className="text-text">{value}</dd>
    </div>
  );
}
