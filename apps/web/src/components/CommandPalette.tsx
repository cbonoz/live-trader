import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import type { Instrument } from "@livetrader/contracts";
import { apiGet, errorMessage } from "../lib/api";
import { cn } from "../lib/format";
import { useDebounced } from "../lib/hooks";
import { useInstrumentsMeta } from "../lib/useInstrumentsMeta";
import { useWorkspace } from "../state/workspace";

export function CommandPalette() {
  const open = useWorkspace((s) => s.paletteOpen);
  const mode = useWorkspace((s) => s.paletteMode);
  const closePalette = useWorkspace((s) => s.closePalette);
  const watchlist = useWorkspace((s) => s.watchlist);
  const focused = useWorkspace((s) => s.focusedInstrumentId);
  const setFocused = useWorkspace((s) => s.setFocused);
  const addToWatchlist = useWorkspace((s) => s.addToWatchlist);
  const replaySetup = useWorkspace((s) => s.replaySetup);
  const setReplaySetup = useWorkspace((s) => s.setReplaySetup);
  const paletteModeWs = useWorkspace((s) => s.mode);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const debounced = useDebounced(q.trim(), 200);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const metaQ = useInstrumentsMeta(watchlist);

  const searchQ = useQuery<Instrument[]>({
    queryKey: ["instrumentSearch", debounced],
    queryFn: () => apiGet<Instrument[]>(`/api/v1/instruments/search?q=${encodeURIComponent(debounced)}&limit=15`),
    enabled: open && debounced.length > 0,
    staleTime: 15_000,
  });

  useEffect(() => {
    if (open) {
      setQ("");
      setActive(0);
      setTimeout(() => inputRef.current?.focus(), 0);
    }
  }, [open]);

  const localMatches = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const ids = mode === "watchlistAdd" ? watchlist : [focused, ...watchlist.filter((id) => id !== focused)];
    const unique = [...new Set(ids)];
    return unique
      .map((id) => ({ id, meta: metaQ.data?.[id]?.instrument }))
      .filter(({ id, meta }) => !ql || id.toLowerCase().includes(ql) || (meta?.symbol ?? "").toLowerCase().includes(ql) || (meta?.name ?? "").toLowerCase().includes(ql))
      .map(({ id, meta }) => meta ?? fallbackInstrument(id));
  }, [q, watchlist, focused, metaQ.data, mode]);

  const results = useMemo(() => {
    const seen = new Set<string>();
    const out: Instrument[] = [];
    for (const r of localMatches) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push(r);
    }
    for (const r of searchQ.data ?? []) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      out.push(r);
    }
    return out.slice(0, 30);
  }, [localMatches, searchQ.data]);

  useEffect(() => {
    setActive(0);
  }, [q, searchQ.dataUpdatedAt]);

  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  if (!open) return null;

  const choose = (inst: Instrument) => {
    if (mode === "watchlistAdd") {
      addToWatchlist(inst.id);
      setFocused(inst.id);
      if (paletteModeWs === "replay" && replaySetup) setReplaySetup({ ...replaySetup, instrumentId: inst.id });
    } else {
      setFocused(inst.id);
      if (paletteModeWs === "replay" && replaySetup) setReplaySetup({ ...replaySetup, instrumentId: inst.id });
    }
    closePalette();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(results.length - 1, a + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const r = results[active];
      if (r) choose(r);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closePalette();
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 px-4 pt-[12vh]" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && closePalette()}>
      <div className="w-full max-w-xl overflow-hidden rounded-lg border border-border bg-surface shadow-2xl fade-in" role="dialog" aria-modal="true" aria-label="Symbol search" data-testid="command-palette">
        <div className="flex items-center gap-2 border-b border-border px-3.5 py-3">
          <Search size={16} className="text-muted" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={mode === "watchlistAdd" ? "Add symbol to watchlist… (e.g. SPY, NVDA, BTC-USD)" : "Search symbols, ETFs, crypto… (e.g. SPY)"}
            className="flex-1 bg-transparent text-sm text-text placeholder:text-muted focus:outline-none"
            aria-label="Search symbols"
            aria-controls="palette-results"
            aria-activedescendant={results[active] ? `palette-item-${results[active]!.id}` : undefined}
            data-testid="palette-input"
          />
          <kbd className="rounded border border-border bg-raised px-1.5 py-0.5 font-mono text-[10px] text-muted">Esc</kbd>
        </div>
        <div ref={listRef} id="palette-results" role="listbox" className="max-h-[52vh] overflow-y-auto p-1.5" aria-label="Search results">
          {results.length === 0 && (
            <div className="px-3 py-6 text-center text-xs text-muted">
              {searchQ.isFetching ? (
                "Searching…"
              ) : q.trim() ? (
                <>
                  No match for <span className="font-mono text-text">{q.trim().toUpperCase()}</span>. Try a ticker like SPY, QQQ, AAPL, NVDA, or BTC-USD.
                </>
              ) : (
                "Start typing a symbol or company name."
              )}
            </div>
          )}
          {searchQ.isError && results.length === 0 && <div className="px-3 py-2 text-xs text-warning">Provider search failed: {errorMessage(searchQ.error)}</div>}
          {results.map((r, idx) => {
            const inWatchlist = watchlist.includes(r.id);
            return (
              <button
                key={r.id}
                id={`palette-item-${r.id}`}
                data-idx={idx}
                role="option"
                aria-selected={idx === active}
                type="button"
                onMouseEnter={() => setActive(idx)}
                onClick={() => choose(r)}
                className={cn("flex w-full items-center gap-3 rounded px-2.5 py-2 text-left", idx === active ? "bg-accent/15" : "hover:bg-raised/60")}
                data-testid={`palette-result-${r.symbol}`}
              >
                <span className="mono w-20 shrink-0 text-sm font-semibold text-text">{r.symbol}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs text-text">{r.name}</span>
                  <span className="block truncate text-[10px] text-muted">
                    {r.exchange} · {r.assetClass === "crypto_spot" ? "Spot crypto" : "US equity/ETF"}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  {r.id === focused && <span className="rounded border border-accent/30 bg-accent/10 px-1.5 py-0.5 text-[10px] text-accent">focused</span>}
                  {mode === "watchlistAdd" && inWatchlist ? (
                    <span className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted">in watchlist</span>
                  ) : (
                    <span className={cn("rounded border px-1.5 py-0.5 text-[10px]", r.assetClass === "crypto_spot" ? "border-info/30 bg-info/10 text-info" : "border-border bg-raised text-muted")}>
                      {r.assetClass === "crypto_spot" ? "CRYPTO" : "EQUITY"}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
        <div className="flex items-center justify-between border-t border-border bg-raised/30 px-3.5 py-2 text-[10px] text-muted">
          <span>
            <kbd className="rounded border border-border bg-bg px-1 font-mono">↑</kbd> <kbd className="rounded border border-border bg-bg px-1 font-mono">↓</kbd> navigate ·{" "}
            <kbd className="rounded border border-border bg-bg px-1 font-mono">Enter</kbd> {mode === "watchlistAdd" ? "add & focus" : "switch symbol"} · <kbd className="rounded border border-border bg-bg px-1 font-mono">Esc</kbd> close
          </span>
          <span>Local watchlist first · provider search (debounced 200ms)</span>
        </div>
      </div>
    </div>
  );
}

function fallbackInstrument(id: string): Instrument {
  const [cls, symbol = id] = id.split(":");
  return {
    id,
    symbol,
    name: symbol,
    assetClass: cls === "crypto_spot" ? "crypto_spot" : "us_equity",
    exchange: cls === "crypto_spot" ? "Crypto" : "US",
    currency: "USD",
    timezone: cls === "crypto_spot" ? "UTC" : "America/New_York",
    tickSize: 0.01,
    tradable: true,
  };
}
