import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Eye, EyeOff, Plus, Trash } from "lucide-react";
import type { Bar, IndicatorSnapshotMessage, IndicatorLatest, TechnicalsSummary } from "@livetrader/contracts";
import { computeSeries, getIndicator, makeIndicatorConfig } from "@livetrader/indicators";
import { apiGet, errorMessage } from "../lib/api";
import { cn, fmtNum, fmtPrice, fmtTime, tzForInstrument, tzLabelShort } from "../lib/format";
import { useWorkspace } from "../state/workspace";
import { Badge, Button, EmptyState, IconButton, Spinner, Toggle } from "./ui";
import { useInstrument } from "./TopBar";

const STATE_TONE: Record<string, "up" | "down" | "warning" | "info" | "muted" | "neutral"> = {
  bullish: "up",
  bearish: "down",
  overbought: "warning",
  oversold: "info",
  neutral: "muted",
  warming_up: "neutral",
};

export function TechnicalsTab() {
  const focused = useWorkspace((s) => s.focusedInstrumentId);
  const interval = useWorkspace((s) => s.interval);
  const layout = useWorkspace((s) => s.layout);
  const setIndicators = useWorkspace((s) => s.setIndicators);
  const setIndicatorManagerOpen = useWorkspace((s) => s.setIndicatorManagerOpen);
  const [includeForming, setIncludeForming] = useState(false);
  const instrumentQ = useInstrument(focused);
  const inst = instrumentQ.data?.instrument;
  const tz = tzForInstrument(inst);
  const tzLab = tzLabelShort(inst);
  const tick = inst?.tickSize ?? 0.01;

  const indQ = useQuery<{ snapshot: IndicatorSnapshotMessage & { latest?: IndicatorLatest[] }; technicals: TechnicalsSummary }>({
    queryKey: ["indicators", focused, interval, includeForming],
    queryFn: () => apiGet(`/api/v1/indicators/${encodeURIComponent(focused)}?interval=${interval}&includeForming=${includeForming}`),
    refetchInterval: 12_000,
    staleTime: 2000,
  });

  // Same cache key as ChartPanel's live bars so custom indicators not in the canonical snapshot can be computed locally.
  const barsQ = useQuery<Bar[]>({
    queryKey: ["bars", focused, interval, "live"],
    queryFn: () => apiGet<Bar[]>(`/api/v1/bars/${encodeURIComponent(focused)}?interval=${interval}&limit=1000`),
    staleTime: Infinity,
    enabled: false,
  });

  const snapshot = indQ.data?.snapshot;
  const technicals = indQ.data?.technicals;

  const rows = useMemo(() => {
    if (!snapshot) return [];
    const bars = barsQ.data ?? [];
    return layout.indicators.map((cfg) => {
      const def = getIndicator(cfg.indicatorId);
      let latestValues: Record<string, number | null> = snapshot.values[cfg.key] ?? {};
      let state: IndicatorLatest["state"] = snapshot.latest?.find((l) => l.key === cfg.key)?.state ?? "neutral";
      let warmupRemaining = 0;
      if (!snapshot.values[cfg.key] && bars.length) {
        const comp = computeSeries(cfg.indicatorId, cfg.params, bars, { timezone: tz });
        for (const out of def.outputs) latestValues[out] = comp.values[out]?.[comp.values[out]!.length - 1] ?? null;
        const primary = def.outputs[0]!;
        if (latestValues[primary] == null) {
          state = "warming_up";
          warmupRemaining = Math.max(1, def.warmup(cfg.params) - bars.length);
        } else {
          state = def.state ? def.state(latestValues) : "neutral";
        }
      } else if (latestValues[def.outputs[0]!] == null) {
        state = "warming_up";
        if (bars.length) warmupRemaining = Math.max(1, def.warmup(cfg.params) - bars.length);
      }
      return { cfg, def, latestValues, state, warmupRemaining };
    });
  }, [snapshot, layout.indicators, barsQ.data, tz]);

  const toggleVisible = (key: string) => {
    const next = layout.indicators.map((c) => (c.key === key ? { ...c, visible: c.visible === false ? true : false } : c));
    setIndicators(next);
  };

  const remove = (cfg: (typeof layout.indicators)[number]) => {
    setIndicators(layout.indicators.filter((c) => c.key !== cfg.key));
  };

  if (indQ.isLoading) {
    return (
      <div className="flex items-center gap-2 p-4 text-xs text-muted">
        <Spinner /> Loading technicals…
      </div>
    );
  }
  if (indQ.isError || !snapshot || !technicals) {
    return (
      <div className="p-4">
        <EmptyState title="Technicals unavailable">
          <div className="mt-1">{errorMessage(indQ.error)}</div>
          <Button size="sm" className="mt-3" onClick={() => void indQ.refetch()}>
            Retry
          </Button>
        </EmptyState>
      </div>
    );
  }

  const basisText = snapshot.finalized || !includeForming
    ? `closed-bar basis · finalized${snapshot.asOf ? ` as of ${fmtTime(snapshot.asOf, tz)} ${tzLab}` : ""}${!snapshot.finalized && !includeForming ? " (forming bar excluded)" : ""}`
    : `includes forming bar (provisional)${snapshot.asOf ? ` · as of ${fmtTime(snapshot.asOf, tz)} ${tzLab}` : ""}`;

  return (
    <div className="flex flex-col gap-3 p-4" data-testid="technicals-tab">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-text">Technicals</h2>
          <p className="text-[11px] text-muted">Deterministic rules on computed indicator values. Not advice.</p>
        </div>
        <Button size="sm" variant="secondary" onClick={() => setIndicatorManagerOpen(true)} data-testid="technicals-add-indicator">
          <Plus size={13} /> Indicators
        </Button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-raised/30 px-3 py-2 text-[11px]">
        <span className="text-muted">{basisText}</span>
        <label className="flex cursor-pointer items-center gap-2 text-text">
          <Toggle checked={includeForming} onChange={setIncludeForming} label="Include forming bar in rail values" />
          Include forming bar
        </label>
      </div>

      <section aria-label="Summary" className="flex flex-col gap-1.5">
        {technicals.lines.map((l) => (
          <div key={l.ruleId} className="rounded border border-border bg-bg/50 px-3 py-2" data-testid={`technicals-line-${l.label.toLowerCase()}`}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[11px] font-semibold text-text">{l.label}</span>
              <span className="mono text-[9px] text-muted">{l.ruleId}</span>
            </div>
            <p className="mt-0.5 text-xs leading-relaxed text-text/90">{l.text}</p>
          </div>
        ))}
      </section>

      <section aria-label="Conditions met">
        <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">Conditions met (observations)</h3>
        <div className="flex flex-col gap-1">
          {technicals.conditions.map((c) => (
            <div key={c.ruleId} className={cn("flex items-center gap-2 rounded border px-2.5 py-1 text-[11px]", c.met ? "border-accent/30 bg-accent/10 text-text" : "border-border bg-bg/30 text-muted")} title={c.ruleId}>
              <span className={cn("flex h-4 w-4 items-center justify-center rounded-full border text-[9px]", c.met ? "border-up/50 bg-up/20 text-up" : "border-border text-muted")}>{c.met ? "✓" : "○"}</span>
              <span>{c.text}</span>
              <span className="ml-auto mono text-[9px] text-muted">{c.ruleId}</span>
            </div>
          ))}
        </div>
      </section>

      <section aria-label="Indicator list">
        <h3 className="mb-1.5 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted">
          <span>Active indicators ({rows.length})</span>
          <span className="font-normal normal-case text-muted">{snapshot.includesFormingBar ? "includes forming bar" : "closed-bar basis"}</span>
        </h3>
        {rows.length === 0 && (
          <EmptyState title="No indicators in this layout">
            <button type="button" className="text-accent hover:underline" onClick={() => setIndicatorManagerOpen(true)}>
              Add indicators or choose a preset
            </button>
          </EmptyState>
        )}
        <div className="flex flex-col gap-1.5">
          {rows.map(({ cfg, def, latestValues, state, warmupRemaining }) => {
            const visible = cfg.visible !== false;
            return (
              <div key={cfg.key} className={cn("rounded border border-border bg-bg/50 px-3 py-2", !visible && "opacity-60")} data-testid={`indicator-row-${cfg.key}`}>
                <div className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: cfg.color ?? "#4C8DFF" }} aria-hidden="true" />
                  <span className="text-xs font-medium text-text">{def.name}</span>
                  <span className="mono text-[10px] text-muted">{cfg.key}</span>
                  <Badge tone={STATE_TONE[state] ?? "muted"} className="ml-auto">
                    {state === "warming_up" ? `warming up · needs ${warmupRemaining} more bar${warmupRemaining === 1 ? "" : "s"}` : state}
                  </Badge>
                </div>
                <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 pl-4">
                  {def.outputs.map((out) => {
                    const v = latestValues[out];
                    if (v == null) return (
                      <span key={out} className="mono text-[11px] text-muted">
                        {out} <span className="text-muted">—</span>
                      </span>
                    );
                    const formatted = def.format === "price" ? fmtPrice(v, tick) : def.format === "percent" ? `${fmtNum(v, 2)}%` : def.format === "volume" ? fmtNum(v, 0) : fmtNum(v, 2);
                    return (
                      <span key={out} className="mono text-[11px] text-text/90">
                        <span className="text-muted">{out}</span> {formatted}
                      </span>
                    );
                  })}
                </div>
                <div className="mt-1 flex items-center justify-between pl-4 text-[10px] text-muted">
                  <span>
                    {def.pane} · {def.format} · {snapshot.includesFormingBar ? "forming-bar basis" : "closed-bar basis"} · warm-up {def.warmup(cfg.params)} bars
                  </span>
                  <div className="flex items-center gap-0.5">
                    <IconButton label={visible ? `Hide ${def.name}` : `Show ${def.name}`} onClick={() => toggleVisible(cfg.key)} className="h-6 w-6">
                      {visible ? <Eye size={13} /> : <EyeOff size={13} />}
                    </IconButton>
                    <IconButton label={`Remove ${def.name}`} onClick={() => remove(cfg)} className="h-6 w-6 hover:text-down">
                      <Trash size={13} />
                    </IconButton>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>
      <p className="text-[10px] leading-relaxed text-muted">
        Conditions are transparent observations with rule IDs, not buy/sell recommendations. Forming-bar values are provisional until the bar closes. Indicator values recompute per loaded timeframe.
      </p>
    </div>
  );
}

export function ensureIndicatorConfig(id: string, params: Record<string, number | string | boolean>) {
  return makeIndicatorConfig(id, params);
}
