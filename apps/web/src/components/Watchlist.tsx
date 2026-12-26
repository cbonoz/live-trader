import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import type { WatchlistQuote } from "@livetrader/contracts";
import { apiSend } from "../lib/api";
import { changeTextClass, cn, directionGlyph, fmtPct, fmtPrice, sessionLabelText, tzForInstrument } from "../lib/format";
import { useMarket } from "../lib/hooks";
import { useInstrumentsMeta } from "../lib/useInstrumentsMeta";
import { useWorkspace, type SortMode } from "../state/workspace";
import { Badge, IconButton, Spinner } from "./ui";

function qualityColor(freshness: string | undefined): string {
  if (freshness === "demo") return "bg-warning";
  if (freshness === "live") return "bg-up";
  if (freshness === "delayed") return "bg-warning";
  return "bg-muted";
}

function sessionTone(label: string): "up" | "muted" | "info" | "warning" {
  if (label === "RTH") return "up";
  if (label === "24/7") return "info";
  if (label === "PRE" || label === "AH") return "warning";
  return "muted";
}

export function Watchlist() {
  const { watchlist, watchlistSort, setWatchlistSort, focusedInstrumentId, setFocused, removeFromWatchlist, openPalette, colorBlindMode, mode, replaySetup, setReplaySetup } = useWorkspace();
  const watchQuotes = useMarket((s) => s.watchlistQuotes);
  const metaQ = useInstrumentsMeta(watchlist);
  const queryClient = useQueryClient();
  const [collapsed, setCollapsed] = useState(false);
  const skipPersist = useRef(true);
  const sortMode = watchlistSort;

  // Persist watchlist changes to the local server (single owner workspace).
  useEffect(() => {
    if (skipPersist.current) {
      skipPersist.current = false;
      return;
    }
    const t = setTimeout(() => {
      apiSend("PUT", "/api/v1/watchlists/default", { items: watchlist, sort: sortMode })
        .then(() => queryClient.invalidateQueries({ queryKey: ["watchlists"] }))
        .catch(() => {});
    }, 400);
    return () => clearTimeout(t);
  }, [watchlist, sortMode, queryClient]);

  const rows = useMemo(() => {
    const items = watchlist.map((id) => ({ id, q: watchQuotes[id] as WatchlistQuote | undefined }));
    if (sortMode === "changePct") items.sort((a, b) => (b.q?.changePct ?? -Infinity) - (a.q?.changePct ?? -Infinity));
    else if (sortMode === "relativeVolume") items.sort((a, b) => (b.q?.relativeVolume ?? -Infinity) - (a.q?.relativeVolume ?? -Infinity));
    return items;
  }, [watchlist, watchQuotes, sortMode]);

  const focus = (id: string) => {
    if (mode === "replay" && replaySetup) {
      setReplaySetup({ ...replaySetup, instrumentId: id });
      setFocused(id);
      return;
    }
    setFocused(id);
  };

  return (
    <>
      {/* Full watchlist (>= 1280px) */}
      <aside className={cn("hidden shrink-0 flex-col border-r border-border bg-surface xl:flex", collapsed ? "w-10" : "w-64")} aria-label="Watchlist">
        {collapsed ? (
          <div className="flex flex-col items-center gap-1 py-2">
            <IconButton label="Expand watchlist" onClick={() => setCollapsed(false)}>
              <Plus size={15} />
            </IconButton>
            {rows.map(({ id }) => {
              const sym = metaQ.data?.[id]?.instrument.symbol ?? id.split(":")[1] ?? id;
              const active = id === focusedInstrumentId;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => focus(id)}
                  className={cn("flex h-8 w-8 items-center justify-center rounded font-mono text-[10px] font-semibold", active ? "bg-accent/20 text-accent" : "text-muted hover:bg-raised hover:text-text")}
                  title={sym}
                >
                  {sym.slice(0, 3)}
                </button>
              );
            })}
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between border-b border-border px-3 py-2">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-muted">Watchlist</div>
                <div className="text-[10px] text-muted">{watchlist.length} / 50 · live quotes ~1 Hz</div>
              </div>
              <div className="flex items-center gap-0.5">
                <IconButton label="Add symbol to watchlist" onClick={() => openPalette("watchlistAdd")} data-testid="watchlist-add">
                  <Plus size={15} />
                </IconButton>
                <IconButton label="Collapse watchlist" onClick={() => setCollapsed(true)}>
                  <X size={14} />
                </IconButton>
              </div>
            </div>
            <div className="flex items-center gap-2 border-b border-border px-3 py-1.5">
              <label className="text-[11px] text-muted" htmlFor="watchlist-sort">
                Sort
              </label>
              <select
                id="watchlist-sort"
                value={sortMode}
                onChange={(e) => setWatchlistSort(e.target.value as SortMode)}
                className="flex-1 rounded border border-border bg-bg px-1.5 py-1 text-xs text-text focus:border-accent focus:outline-none"
              >
                <option value="manual">Manual</option>
                <option value="changePct">% Change</option>
                <option value="relativeVolume">Relative Volume</option>
              </select>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto py-1" role="list" aria-label="Watchlist instruments">
              {rows.length === 0 && (
                <div className="px-3 py-6 text-center text-xs text-muted">
                  No symbols yet.
                  <button type="button" className="ml-1 text-accent hover:underline" onClick={() => openPalette("watchlistAdd")}>
                    Add SPY
                  </button>
                </div>
              )}
              {rows.map(({ id, q }) => {
                const meta = metaQ.data?.[id];
                const inst = meta?.instrument;
                const symbol = inst?.symbol ?? id.split(":")[1] ?? id;
                const name = inst?.name ?? "";
                const tick = inst?.tickSize ?? 0.01;
                const active = id === focusedInstrumentId;
                const up = (q?.changePct ?? 0) > 0;
                const down = (q?.changePct ?? 0) < 0;
                const dir = q?.direction ?? (up ? "up" : down ? "down" : "flat");
                const arrowCls = dir === "up" ? "text-up" : dir === "down" ? "text-down" : "text-muted";
                return (
                  <div key={id} role="listitem" className={cn("group relative border-l-2 px-2.5 py-1.5 transition-colors hover:bg-raised/60", active ? "border-accent bg-raised/80" : "border-transparent")}>
                    <button type="button" onClick={() => focus(id)} className="flex w-full flex-col gap-0.5 text-left" title={`${symbol} · ${name}`} aria-current={active ? "true" : undefined} data-testid={`watchlist-row-${symbol}`} data-symbol={symbol}>
                      <div className="flex items-center gap-1.5">
                        <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", qualityColor(q?.freshness))} title={`Data quality: ${q?.freshness ?? "loading"}`} />
                        <span className="mono text-[13px] font-semibold text-text">{symbol}</span>
                        <Badge tone={sessionTone(q?.sessionLabel ?? (inst?.assetClass === "crypto_spot" ? "24/7" : "CLOSED"))} className="px-1 py-0 text-[9px]">
                          {q?.sessionLabel ? sessionLabelText(q.sessionLabel) : inst?.assetClass === "crypto_spot" ? "24/7" : "…"}
                        </Badge>
                        <span className={cn("ml-auto mono text-[13px] font-medium tabular", active ? "text-text" : "text-text/90")} data-testid={`watchlist-last-${symbol}`}>
                          {q ? fmtPrice(q.last, tick) : <span className="shimmer text-muted">—</span>}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 pl-3">
                        <span className={cn("mono text-[11px]", changeTextClass(q?.changePct, colorBlindMode))} data-testid={`watchlist-change-${symbol}`}>
                          {q ? `${fmtPct(q.changePct)} ${directionGlyph(dir)}` : "—"}
                        </span>
                        <span className="text-[10px] text-muted" title="Gap % from prior close at the open">
                          gap {q?.gapPct != null ? fmtPct(q.gapPct) : "—"}
                        </span>
                        <span className="text-[10px] text-muted" title="Relative volume vs same time of day (prior sessions)">
                          rvol {q?.relativeVolume != null ? `${q.relativeVolume.toFixed(2)}×` : "—"}
                        </span>
                        <span className={cn("ml-auto text-[10px]", arrowCls)} aria-hidden="true">
                          {dir === "up" ? <ArrowUp size={11} /> : dir === "down" ? <ArrowDown size={11} /> : null}
                        </span>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        removeFromWatchlist(id);
                      }}
                      className="absolute right-1.5 top-1.5 hidden rounded p-0.5 text-muted hover:bg-down/20 hover:text-down group-hover:block"
                      aria-label={`Remove ${symbol} from watchlist`}
                      title={`Remove ${symbol}`}
                    >
                      <X size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
            <div className="border-t border-border px-3 py-2 text-[10px] text-muted">
              <kbd className="rounded border border-border bg-raised px-1 font-mono">[</kbd> <kbd className="rounded border border-border bg-raised px-1 font-mono">]</kbd> hop symbols · quotes batched at ~1 Hz
            </div>
          </>
        )}
      </aside>

      {/* Compact icon rail (1024–1279px) */}
      <aside className="hidden w-12 shrink-0 flex-col items-center gap-1 border-r border-border bg-surface py-2 lg:flex xl:hidden" aria-label="Watchlist compact">
        <IconButton label="Add symbol to watchlist" onClick={() => openPalette("watchlistAdd")}>
          <Plus size={15} />
        </IconButton>
        {rows.map(({ id, q }) => {
          const symbol = metaQ.data?.[id]?.instrument.symbol ?? id.split(":")[1] ?? id;
          const active = id === focusedInstrumentId;
          return (
            <button
              key={id}
              type="button"
              onClick={() => focus(id)}
              title={`${symbol} ${q ? fmtPrice(q.last, metaQ.data?.[id]?.instrument.tickSize ?? 0.01) : ""}`}
              className={cn("relative flex h-9 w-9 flex-col items-center justify-center rounded font-mono text-[9px] font-semibold", active ? "bg-accent/20 text-accent" : "text-muted hover:bg-raised hover:text-text")}
            >
              <span className={cn("absolute right-1 top-1 h-1 w-1 rounded-full", qualityColor(q?.freshness))} />
              {symbol.slice(0, 3)}
            </button>
          );
        })}
      </aside>
    </>
  );
}

export function useWatchlistReady(watchlist: string[]): boolean {
  const metaQ = useInstrumentsMeta(watchlist);
  return !metaQ.isLoading;
}

export { tzForInstrument };
export { Spinner };
