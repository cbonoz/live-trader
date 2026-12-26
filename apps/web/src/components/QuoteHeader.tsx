import { useEffect, useRef, useState } from "react";
import { useWorkspace } from "../state/workspace";
import { useMarket, useNow } from "../lib/hooks";
import { useInstrument, useAppStatus } from "./TopBar";
import { changeTextClass, cn, fmtClockShort, fmtPct, fmtPrice, fmtSignedPrice, fmtTime, fmtVolume, sessionLabelText, tzForInstrument, tzLabelShort } from "../lib/format";
import { Badge } from "./ui";

export function QuoteHeader({ instrumentIdOverride }: { instrumentIdOverride?: string }) {
  const focused = useWorkspace((s) => s.focusedInstrumentId);
  const instrumentId = instrumentIdOverride ?? focused;
  const colorBlind = useWorkspace((s) => s.colorBlindMode);
  const instrumentQ = useInstrument(instrumentId);
  const statusQ = useAppStatus();
  const quote = useMarket((s) => s.quotes[instrumentId]);
  const liveSession = useMarket((s) => s.sessions[instrumentId]);
  const indicatorSnap = useMarket((s) => s.indicators[`${instrumentId}|${useWorkspace.getState().interval}`]);
  const now = useNow(1000);

  const inst = instrumentQ.data?.instrument;
  const session = liveSession ?? instrumentQ.data?.session;
  const tick = inst?.tickSize ?? 0.01;
  const tz = tzForInstrument(inst);
  const tzLab = tzLabelShort(inst);
  const provider = statusQ.data?.provider;
  const isDemo = provider?.providerId === "demo";

  const prevLast = useRef<number | null>(null);
  const [flash, setFlash] = useState<"up" | "down" | null>(null);
  useEffect(() => {
    if (!quote) return;
    const prev = prevLast.current;
    if (prev != null && quote.last !== prev) {
      setFlash(quote.last > prev ? "up" : "down");
      const t = setTimeout(() => setFlash(null), 420);
      prevLast.current = quote.last;
      return () => clearTimeout(t);
    }
    prevLast.current = quote.last;
  }, [quote?.last, quote?.ts]);

  const vwap = indicatorSnap?.values?.["vwap"]?.vwap ?? null;
  const atrPct = indicatorSnap?.values?.["atr:14"]?.atrPct ?? null;
  const phase = session?.phase ?? "closed";
  const isClosed = phase === "closed" || phase === "pre" || phase === "post";
  const spread = quote && quote.bid != null && quote.ask != null ? quote.ask - quote.bid : null;
  const spreadBps = quote && quote.bid != null && quote.ask != null && quote.bid > 0 ? (spread! / ((quote.bid + quote.ask) / 2)) * 10_000 : null;

  return (
    <section className={cn("shrink-0 border-b border-border bg-surface/70 px-4 py-2.5 transition-opacity", isClosed && "opacity-90")} aria-label="Quote header">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <div className="min-w-[160px]">
          <div className="flex items-center gap-2">
            <h1 className="mono text-lg font-semibold text-text" data-testid="quote-symbol">
              {inst?.symbol ?? instrumentId.split(":")[1]}
            </h1>
            {session && (
              <Badge tone={session.sessionLabel === "RTH" ? "up" : session.sessionLabel === "CLOSED" ? "muted" : session.sessionLabel === "24/7" ? "info" : "warning"} data-testid="quote-session-badge">
                {sessionLabelText(session.sessionLabel)}
              </Badge>
            )}
            {session?.stale && (
              <Badge tone="warning" data-testid="quote-stale-badge">
                STALE since {session.staleSince ? fmtTime(session.staleSince, tz, true) : "—"} {tzLab}
              </Badge>
            )}
            {session?.phase === "pre" && <Badge tone="warning">PRE</Badge>}
            {session?.phase === "post" && <Badge tone="warning">AH</Badge>}
          </div>
          <div className="truncate text-[11px] text-muted" title={`${inst?.name ?? ""} · ${inst?.exchange ?? ""}`}>
            {inst?.name ?? "Loading instrument…"} · {inst?.exchange ?? ""} · {inst?.assetClass === "crypto_spot" ? "Spot crypto 24/7" : "US equity/ETF"}
          </div>
        </div>

        <div className="flex items-baseline gap-2">
          <span
            className={cn("mono rounded px-1 text-[30px] font-semibold leading-none tracking-tight text-text", flash === "up" ? "flash-up" : flash === "down" ? "flash-down" : "")}
            data-testid="quote-last"
            aria-live="off"
          >
            {quote ? fmtPrice(quote.last, tick) : "—"}
          </span>
          {quote && (
            <div className="flex flex-col leading-tight">
              <span className={cn("mono text-[13px] font-medium", changeTextClass(quote.change, colorBlind))} data-testid="quote-change">
                {fmtSignedPrice(quote.change, tick)} ({fmtPct(quote.changePct)}) {quote.change > 0 ? "▲" : quote.change < 0 ? "▼" : "●"}
              </span>
              <span className="text-[10px] text-muted">
                vs prior close {fmtPrice(quote.prevClose, tick)}
                {session?.lastUpdate ? ` · last ${fmtTime(session.lastUpdate, tz, true)} ${tzLab}` : ""}
              </span>
            </div>
          )}
        </div>

        <dl className="ml-auto grid grid-cols-2 gap-x-4 gap-y-0.5 text-[11px] sm:grid-cols-4 lg:grid-cols-7" aria-label="Intraday metrics">
          <div>
            <dt className="text-muted">Bid / Ask</dt>
            <dd className="mono text-text" data-testid="quote-bidask">
              {quote?.bid != null && quote?.ask != null ? `${fmtPrice(quote.bid, tick)} × ${fmtPrice(quote.ask, tick)}` : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-muted">Spread</dt>
            <dd className="mono text-text">{spread != null ? `${fmtPrice(spread, tick)}${spreadBps != null ? ` · ${spreadBps.toFixed(1)} bps` : ""}` : "—"}</dd>
          </div>
          <div>
            <dt className="text-muted">Day O / H</dt>
            <dd className="mono text-text">{quote ? `${fmtPrice(quote.open, tick)} / ${fmtPrice(quote.high, tick)}` : "—"}</dd>
          </div>
          <div>
            <dt className="text-muted">Day L / C</dt>
            <dd className="mono text-text">{quote ? `${fmtPrice(quote.low, tick)} / ${fmtPrice(quote.last, tick)}` : "—"}</dd>
          </div>
          <div>
            <dt className="text-muted">Volume</dt>
            <dd className="mono text-text" data-testid="quote-volume">
              {quote ? fmtVolume(quote.volume) : "—"}
            </dd>
          </div>
          <div>
            <dt className="text-muted">VWAP</dt>
            <dd className="mono text-text">{vwap != null ? fmtPrice(vwap, tick) : "—"}</dd>
          </div>
          <div>
            <dt className="text-muted">ATR%</dt>
            <dd className="mono text-text">{atrPct != null ? `${atrPct.toFixed(2)}%` : "—"}</dd>
          </div>
        </dl>
      </div>

      {isClosed && session && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-muted" data-testid="closed-market-note">
          <span className="text-warning">
            {phase === "closed" ? "Market closed" : phase === "pre" ? "Pre-market" : "After-hours"} · last update{" "}
            {session.lastUpdate ? `${fmtTime(session.lastUpdate, tz)} ${tzLab}` : "—"}
            {session.nextOpen != null ? ` · opens in ${fmtClockShort(session.nextOpen - now)} (${fmtTime(session.nextOpen, tz)} ${tzLab})` : ""}
          </span>
          <span>
            {instrumentId.startsWith("us_equity:") ? "No new equity bars, indicators, or forecasts until the next regular open. Replay and what-if analysis remain available." : "Crypto analysis continues 24/7."}
          </span>
        </div>
      )}
      {isDemo && (
        <div className="mt-1.5 rounded border border-warning/25 bg-warning/10 px-2 py-1 text-[11px] text-warning" data-testid="demo-banner" role="status">
          Simulated demo data — not real market prices. Virtual session clock; forecasts, alerts, and replay are all simulated for offline development and testing.
        </div>
      )}
    </section>
  );
}
