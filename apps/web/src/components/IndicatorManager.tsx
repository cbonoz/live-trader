import { useMemo, useState } from "react";
import { Plus, Search, Trash } from "lucide-react";
import type { IndicatorConfig, IndicatorParams } from "@livetrader/contracts";
import { ALL_INDICATORS, getIndicator, makeIndicatorConfig } from "@livetrader/indicators";
import { cn } from "../lib/format";
import { PRESET_LIST, useWorkspace } from "../state/workspace";
import { Badge, Button, Field, IconButton, inputClass, Modal, Toggle } from "./ui";

const COLOR_CHOICES = ["#4C8DFF", "#4CC3FF", "#F5A524", "#1FCB8A", "#8B7CFF", "#F0525B", "#E6EDF3"];

function defaultColorFor(cfg: IndicatorConfig): string {
  return cfg.color ?? COLOR_CHOICES[0]!;
}

export function IndicatorManager() {
  const open = useWorkspace((s) => s.indicatorManagerOpen);
  const setOpen = useWorkspace((s) => s.setIndicatorManagerOpen);
  const layout = useWorkspace((s) => s.layout);
  const setIndicators = useWorkspace((s) => s.setIndicators);
  const setLayout = useWorkspace((s) => s.setLayout);
  const applyPreset = useWorkspace((s) => s.applyPreset);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [params, setParams] = useState<IndicatorParams>({});
  const [error, setError] = useState<string | null>(null);

  const overlays = useMemo(() => ALL_INDICATORS.filter((d) => d.pane === "overlay" && (!query || d.name.toLowerCase().includes(query.toLowerCase()) || d.id.includes(query.toLowerCase()))), [query]);
  const oscillators = useMemo(() => ALL_INDICATORS.filter((d) => d.pane === "oscillator" && (!query || d.name.toLowerCase().includes(query.toLowerCase()) || d.id.includes(query.toLowerCase()))), [query]);
  const selectedDef = selectedId ? getIndicator(selectedId) : null;

  const visibleOscillatorCount = layout.indicators.filter((c) => c.pane === "oscillator" && c.visible !== false).length;

  const choose = (id: string) => {
    setSelectedId(id);
    const def = getIndicator(id);
    setParams({ ...def.defaults });
    setError(null);
  };

  const addIndicator = () => {
    if (!selectedDef || !selectedId) return;
    // Validate params against defaults: numeric defaults must produce finite numbers with sensible bounds.
    const merged: IndicatorParams = {};
    for (const [k, defVal] of Object.entries(selectedDef.defaults)) {
      const val = params[k];
      if (typeof defVal === "number") {
        const n = typeof val === "number" ? val : Number(val);
        if (!Number.isFinite(n)) {
          setError(`${k} must be a finite number`);
          return;
        }
        if (defVal > 0 && !["mult", "step", "valueAreaPct", "max"].includes(k) && n <= 0) {
          setError(`${k} must be positive`);
          return;
        }
        if ((k === "period" || k.endsWith("Period") || k === "fast" || k === "slow" || k === "signal" || k === "rows" || k === "displacement" || k === "chikou" || k === "kPeriod" || k === "kSmooth" || k === "dSmooth") && (!Number.isInteger(n) || n < 1 || n > 500)) {
          setError(`${k} must be a whole number between 1 and 500`);
          return;
        }
        if (k === "mult" && (n <= 0 || n > 20)) {
          setError("mult must be between 0 and 20");
          return;
        }
        if (k === "step" && (n <= 0 || n > 1)) {
          setError("step must be between 0 and 1");
          return;
        }
        if (k === "max" && (n <= 0 || n > 1)) {
          setError("max must be between 0 and 1");
          return;
        }
        if (k === "valueAreaPct" && (n <= 0.1 || n > 1)) {
          setError("valueAreaPct must be between 0.1 and 1");
          return;
        }
        merged[k] = n;
      } else if (typeof defVal === "boolean") {
        merged[k] = Boolean(val);
      } else {
        merged[k] = String(val ?? defVal);
      }
    }
    const config = makeIndicatorConfig(selectedId, merged);
    if (config.pane === "oscillator") {
      // Volume is represented as a pane; when hidden, it does not count.
      const nextOsc = layout.indicators.filter((c) => c.pane === "oscillator" && c.visible !== false).length + 1;
      if (nextOsc > 3) {
        setError("Max three oscillator panes are supported (volume counts as a pane). Remove or hide one before adding another.");
        return;
      }
    }
    const existingIndex = layout.indicators.findIndex((c) => c.key === config.key);
    if (existingIndex >= 0) {
      setError(`This exact indicator (${config.key}) is already in the layout. Adjust parameters to add a different instance.`);
      return;
    }
    setIndicators([...layout.indicators, { ...config, color: COLOR_CHOICES[(layout.indicators.filter((i) => i.pane === config.pane).length) % COLOR_CHOICES.length]! }]);
    if (config.indicatorId === "volume") setLayout({ showVolume: true });
    setError(null);
    setSelectedId(null);
    setParams({});
  };

  const remove = (key: string) => {
    const target = layout.indicators.find((c) => c.key === key);
    setIndicators(layout.indicators.filter((c) => c.key !== key));
    if (target?.indicatorId === "volume") setLayout({ showVolume: false });
  };

  const toggle = (key: string) => {
    const target = layout.indicators.find((c) => c.key === key);
    if (!target) return;
    const willHide = target.visible !== false;
    if (!willHide && target.pane === "oscillator") {
      if (visibleOscillatorCount + 1 > 3) {
        setError("Max three oscillator panes are supported. Hide another oscillator first.");
        return;
      }
    }
    setIndicators(layout.indicators.map((c) => (c.key === key ? { ...c, visible: !willHide } : c)));
    if (target.indicatorId === "volume") setLayout({ showVolume: !willHide });
    setError(null);
  };

  const setColor = (key: string, color: string) => {
    setIndicators(layout.indicators.map((c) => (c.key === key ? { ...c, color } : c)));
  };

  return (
    <Modal open={open} onClose={() => setOpen(false)} title="Indicators & presets" subtitle="24 deterministic indicators · server snapshots and chart overlays share the same math" width="max-w-3xl" testId="indicator-manager">
      <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="flex flex-col gap-3">
          <section>
            <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">Presets</h3>
            <div className="flex flex-wrap gap-1.5">
              {PRESET_LIST.map((p) => (
                <Button
                  key={p.id}
                  size="sm"
                  variant={layout.name.toLowerCase() === p.label.toLowerCase() || (p.id === "intraday_active" && layout.name === "Intraday Active") ? "primary" : "secondary"}
                  onClick={() => {
                    applyPreset(p.id);
                    setError(null);
                  }}
                  data-testid={`preset-${p.id}`}
                >
                  {p.label}
                </Button>
              ))}
            </div>
            <p className="mt-1 text-[10px] text-muted">Intraday Active = VWAP, EMA 9/21, Bollinger(20,2), Volume, RSI(14), MACD(12,26,9). Max three oscillator panes.</p>
          </section>

          <section>
            <h3 className="mb-1.5 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-muted">
              <span>Active indicators ({layout.indicators.length})</span>
              <span className="font-normal normal-case text-muted">oscillator panes {visibleOscillatorCount}/3</span>
            </h3>
            <div className="flex max-h-72 flex-col gap-1 overflow-y-auto pr-1">
              {layout.indicators.map((cfg) => {
                const def = getIndicator(cfg.indicatorId);
                return (
                  <div key={cfg.key} className={cn("flex items-center gap-1.5 rounded border border-border bg-bg/50 px-2 py-1.5", cfg.visible === false && "opacity-60")}>
                    <input
                      type="color"
                      aria-label={`Color for ${def.name}`}
                      value={defaultColorFor(cfg)}
                      onChange={(e) => setColor(cfg.key, e.target.value)}
                      className="h-5 w-5 cursor-pointer rounded border border-border bg-transparent p-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate text-xs text-text">{def.name}</span>
                        <Badge tone={cfg.pane === "overlay" ? "info" : "muted"} className="px-1 py-0 text-[9px]">
                          {cfg.pane === "overlay" ? "overlay" : "pane"}
                        </Badge>
                      </div>
                      <div className="mono truncate text-[10px] text-muted">{cfg.key}</div>
                    </div>
                    <Toggle checked={cfg.visible !== false} onChange={() => toggle(cfg.key)} label={`${cfg.visible !== false ? "Hide" : "Show"} ${def.name}`} />
                    <IconButton label={`Remove ${def.name}`} onClick={() => remove(cfg.key)} className="h-6 w-6 hover:text-down">
                      <Trash size={13} />
                    </IconButton>
                  </div>
                );
              })}
            </div>
          </section>
        </div>

        <div className="flex flex-col gap-3">
          <section>
            <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">Add indicator</h3>
            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted" />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search indicators…" className={cn(inputClass, "pl-8")} aria-label="Search indicators" />
            </div>
            <div className="mt-2 max-h-44 overflow-y-auto rounded border border-border bg-bg/40 p-1">
              {overlays.length > 0 && <div className="px-1.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted">Overlays</div>}
              {overlays.map((d) => (
                <button key={d.id} type="button" onClick={() => choose(d.id)} className={cn("flex w-full items-center justify-between rounded px-2 py-1 text-left text-xs hover:bg-raised", selectedId === d.id ? "bg-accent/15 text-accent" : "text-text")}>
                  <span>{d.name}</span>
                  <span className="mono text-[10px] text-muted">{d.id}</span>
                </button>
              ))}
              {oscillators.length > 0 && <div className="px-1.5 pt-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted">Oscillators / panes</div>}
              {oscillators.map((d) => (
                <button key={d.id} type="button" onClick={() => choose(d.id)} className={cn("flex w-full items-center justify-between rounded px-2 py-1 text-left text-xs hover:bg-raised", selectedId === d.id ? "bg-accent/15 text-accent" : "text-text")}>
                  <span>{d.name}</span>
                  <span className="mono text-[10px] text-muted">{d.id}</span>
                </button>
              ))}
              {overlays.length === 0 && oscillators.length === 0 && <div className="px-2 py-2 text-xs text-muted">No indicator matches “{query}”.</div>}
            </div>
          </section>

          {selectedDef && (
            <section className="rounded border border-border bg-raised/30 p-3" data-testid="indicator-param-form">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-xs font-semibold text-text">{selectedDef.name}</div>
                  <div className="text-[10px] text-muted">{selectedDef.description}</div>
                </div>
                <Badge tone="muted">{selectedDef.pane}</Badge>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2">
                {Object.entries(selectedDef.defaults).map(([k, defVal]) => (
                  <Field key={k} label={k} hint={typeof defVal === "boolean" ? "true / false" : undefined}>
                    {typeof defVal === "boolean" ? (
                      <Toggle checked={Boolean(params[k])} onChange={(v) => setParams({ ...params, [k]: v })} label={k} />
                    ) : (
                      <input
                        type="number"
                        step={typeof defVal === "number" && Number.isInteger(defVal) ? 1 : "any"}
                        value={params[k] == null ? "" : String(params[k])}
                        onChange={(e) => setParams({ ...params, [k]: e.target.value === "" ? "" : Number(e.target.value) })}
                        className={inputClass}
                        aria-label={`${selectedDef.name} ${k}`}
                      />
                    )}
                  </Field>
                ))}
              </div>
              {error && (
                <div className="mt-2 rounded border border-down/40 bg-down/10 px-2 py-1 text-[11px] text-down" role="alert">
                  {error}
                </div>
              )}
              <div className="mt-2 flex items-center justify-between">
                <span className="text-[10px] text-muted">Warm-up requires {selectedDef.warmup(selectedDef.defaults)} bars.</span>
                <Button size="sm" variant="primary" onClick={addIndicator} data-testid="add-indicator-confirm">
                  <Plus size={13} /> Add {selectedDef.name}
                </Button>
              </div>
            </section>
          )}
          {error && !selectedDef && (
            <div className="rounded border border-down/40 bg-down/10 px-2 py-1 text-[11px] text-down" role="alert">
              {error}
            </div>
          )}
          <p className="text-[10px] leading-relaxed text-muted">
            Layout changes are saved to your local workspace and applied to chart overlays/panes and the Technicals tab. Indicators recompute per loaded timeframe; they are never naively resampled from another timeframe.
          </p>
        </div>
      </div>
    </Modal>
  );
}
