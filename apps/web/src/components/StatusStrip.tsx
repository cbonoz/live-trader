import { useEffect, useState } from "react";
import type { ChartCrosshairInfo } from "@livetrader/chart";
import { cn, fmtPrice, fmtTime, fmtVolume, intervalLabel, relTime, tzForInstrument, tzLabelShort } from "../lib/format";
import { useMarket, useNow } from "../lib/hooks";
import { useWorkspace } from "../state/workspace";
import { useInstrument } from "./TopBar";

export function StatusStrip() {
  const focused = useWorkspace((s) => s.focusedInstrumentId);
  const interval = useWorkspace((s) => s.interval);
  const mode = useWorkspace((s) => s.mode);
  const openSettings = useWorkspace((s) => s.openSettings);
  const instrumentQ = useInstrument(focused);
  const inst = instrumentQ.data?.instrument;
  const tick = inst?.tickSize ?? 0.01;
  const tz = tzForInstrument(inst);
  const tzLab = tzLabelShort(inst);
  const quote = useMarket((s) => s.quotes[focused]);
  const session = useMarket((s) => s.sessions[focused]);
  const connection = useMarket((s) => s.connection);
  const now = useNow(1000);
  const [crosshair, setCrosshair] = useState<ChartCrosshairInfo | null>(null);

  useEffect(() => {
    const handler = (e: Event) => setCrosshair((e as CustomEvent<ChartCrosshairInfo | null>).detail ?? null);
    window.addEventListener("lt-crosshair", handler);
    return () => window.removeEventListener("lt-crosshair", handler);
  }, []);

  const forming = session?.phase === "open" || session?.phase === "24/7" || mode === "replay";
  const lastUpdate = quote?.ts ?? null;

  return (
    <footer className="flex h-8 shrink-0 items-center gap-3 overflow-hidden border-t border-border bg-surface px-3 text-[11px] text-muted" role="contentinfo" data-testid="status-strip">
      <div className="flex min-w-0 items-center gap-2 font-mono whitespace-nowrap" data-testid="crosshair-readout">
        {crosshair ? (
          <>
            <span>{fmtTime(crosshair.t, tz)} {tzLab}</span>
            <span>
              O <span className="text-text">{fmtPrice(crosshair.o, tick)}</span> H <span className="text-text">{fmtPrice(crosshair.h, tick)}</span> L <span className="text-text">{fmtPrice(crosshair.l, tick)}</span> C{" "}
              <span className="text-text">{fmtPrice(crosshair.c, tick)}</span>
            </span>
            <span>
              Vol <span className="text-text">{fmtVolume(crosshair.v)}</span>
            </span>
          </>
        ) : (
          <span>{mode === "replay" ? "REPLAY · crosshair OHLCV appears here" : "Hover the chart for crosshair OHLCV"}</span>
        )}
      </div>
      <div className="hidden shrink-0 items-center gap-2 md:flex">
        <span className="rounded border border-border bg-raised px-1.5 py-0.5 font-mono text-[10px] text-text">{intervalLabel(interval)}</span>
        <span className={cn("rounded border px-1.5 py-0.5 text-[10px]", forming ? "border-accent/30 bg-accent/10 text-accent" : "border-border bg-raised text-muted")}>{mode === "replay" ? "replay bar" : forming ? "forming" : "final"}</span>
        {mode === "live" && lastUpdate != null && <span>updated {relTime(lastUpdate, now)}</span>}
        {mode === "live" && connection !== "connected" && <span className="text-warning">{connection}</span>}
      </div>
      {mode === "replay" && (
        <div className="hidden shrink-0 items-center gap-1.5 lg:flex">
          <kbd className="rounded border border-border bg-raised px-1 font-mono text-[10px]">Space</kbd> play/pause
          <kbd className="rounded border border-border bg-raised px-1 font-mono text-[10px]">←</kbd>
          <kbd className="rounded border border-border bg-raised px-1 font-mono text-[10px]">→</kbd> step
          <kbd className="rounded border border-border bg-raised px-1 font-mono text-[10px]">L</kbd> go live
        </div>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <span className="hidden text-[10px] text-muted lg:inline">Personal research tool. Not investment advice. Forecasts are probabilistic and may be wrong.</span>
        <button type="button" onClick={() => openSettings("about")} className="text-[10px] text-accent underline decoration-dotted hover:text-text">
          Disclosures
        </button>
      </div>
    </footer>
  );
}
