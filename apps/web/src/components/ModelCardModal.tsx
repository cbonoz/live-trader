import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AppStatus, ModelCard, Scorecard } from "@livetrader/contracts";
import { apiGet, errorMessage } from "../lib/api";
import { cn, fmtDateTime, fmtNum, fmtPct } from "../lib/format";
import { useWorkspace } from "../state/workspace";
import { useInstrument } from "./TopBar";
import { Badge, Button, EmptyState, Modal, Spinner } from "./ui";

export function ModelCardModal() {
  const open = useWorkspace((s) => s.modelCardOpen);
  const setOpen = useWorkspace((s) => s.setModelCardOpen);
  const focused = useWorkspace((s) => s.focusedInstrumentId);
  const interval = useWorkspace((s) => s.interval);
  const instrumentQ = useInstrument(focused);
  const inst = instrumentQ.data?.instrument;
  const assetClass = inst?.assetClass ?? "us_equity";
  const fcInterval = interval === "5m" ? "5m" : "1m";
  const modelVersion = `baseline_drift_vol.v1:${assetClass}:${fcInterval}`;
  const encoded = encodeURIComponent(modelVersion);
  const cardQ = useQuery<ModelCard>({ queryKey: ["modelCard", modelVersion], queryFn: () => apiGet<ModelCard>(`/api/v1/models/${encoded}`), enabled: open });
  const scQ = useQuery<{ scorecard: Scorecard; models: ModelCard[] }>({ queryKey: ["scorecards", modelVersion], queryFn: () => apiGet(`/api/v1/scorecards?modelVersion=${encoded}`), enabled: open });
  const tz = inst?.assetClass === "crypto_spot" ? "UTC" : (inst?.timezone ?? "America/New_York");
  const sc = scQ.data?.scorecard;
  const card = cardQ.data;
  const hasOutcomes = sc != null && sc.sampleSize > 0;

  return (
    <Modal open={open} onClose={() => setOpen(false)} title="Track record & model card" subtitle={`${inst?.symbol ?? focused.split(":")[1]} · ${fcInterval} · ${modelVersion}`} width="max-w-2xl">
      {cardQ.isLoading || scQ.isLoading ? (
        <div className="flex items-center gap-2 text-xs text-muted">
          <Spinner /> Loading model card and scorecard…
        </div>
      ) : cardQ.isError || !card ? (
        <EmptyState title="Model card unavailable">
          <div className="mt-1">{errorMessage(cardQ.error)}</div>
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-4 text-xs" data-testid="model-card-modal">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={card.status === "baseline" ? "info" : "up"}>{card.status}</Badge>
            <span className="mono text-text">{card.modelKey}</span>
            <span className="mono text-muted">{card.modelVersion}</span>
            {sc?.degraded && <Badge tone="warning">underperforming baseline warning</Badge>}
          </div>
          <p className="leading-relaxed text-muted">{card.description}</p>

          <section className="rounded border border-border bg-raised/30 p-3">
            <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">Out-of-sample scorecard (graded live forecasts only)</h3>
            {!hasOutcomes || !sc ? (
              <p className="text-muted" data-testid="scorecard-empty">
                No graded outcomes yet. Forecasts are scored only after their horizon completes and the target bar is finalized; metrics appear here
                automatically. Nothing is fabricated or back-filled.
              </p>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="scorecard-metrics">
                  <Metric label="Graded outcomes" value={String(sc.sampleSize)} />
                  <Metric label="Direction accuracy" value={sc.directionAccuracy != null ? fmtPct(sc.directionAccuracy * 100, 1, false) : "—"} />
                  <Metric label="Brier score" value={sc.brierScore != null ? fmtNum(sc.brierScore, 4) : "—"} hint="Lower is better; 0.25 = coin flip baseline" />
                  <Metric label="Pinball loss (mean)" value={sc.pinballLoss != null ? fmtNum(sc.pinballLoss, 5) : "—"} />
                  <Metric label="80% interval coverage" value={sc.intervalCoverage != null ? fmtPct(sc.intervalCoverage * 100, 1, false) : "—"} hint="Nominal 80% · acceptable ~75–85%" />
                  <Metric label="Sessions covered" value={String(sc.windowSessions)} />
                  <Metric label="Last graded" value={sc.lastUpdate ? fmtDateTime(sc.lastUpdate, tz) : "—"} />
                  <Metric label="Evaluation window" value={card.evaluationWindow?.sampleSize ? `${card.evaluationWindow.sampleSize} rows` : "live rolling"} />
                </div>
                <p className="mt-2 text-[11px] text-muted">
                  Baseline comparison: this model <span className="text-text">is the transparent baseline</span>. A candidate replaces it only if it beats the baseline
                  out-of-sample on Brier score <span className="text-text">and</span> pinball loss with acceptable 80% interval coverage (75–85%). No candidate model has
                  been promoted in this build, so the baseline is served and its own scorecard is shown. Brier/pinball comparisons against a candidate will appear here
                  after a candidate is trained and evaluated.
                </p>
              </>
            )}
          </section>

          {hasOutcomes && sc && sc.calibration.length > 0 && (
            <section className="rounded border border-border bg-raised/30 p-3">
              <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-muted">Calibration (predicted P(up) vs observed up-rate)</h3>
              <div className="flex flex-col gap-1.5">
                {sc.calibration.map((c) => (
                  <div key={c.bucket} className="flex items-center gap-2">
                    <span className="mono w-14 text-[10px] text-muted">{c.bucket}</span>
                    <div className="relative h-2 flex-1 rounded bg-bg">
                      <div className="absolute inset-y-0 left-0 rounded bg-accent/60" style={{ width: `${c.predicted * 100}%` }} title={`Predicted ${(c.predicted * 100).toFixed(1)}%`} />
                      <div className="absolute -top-0.5 h-3 w-0.5 bg-warning" style={{ left: `${c.observed * 100}%` }} title={`Observed ${(c.observed * 100).toFixed(1)}%`} />
                    </div>
                    <span className="mono w-28 text-right text-[10px] text-text">
                      {(c.predicted * 100).toFixed(0)}% → {(c.observed * 100).toFixed(0)}% <span className="text-muted">n={c.count}</span>
                    </span>
                  </div>
                ))}
              </div>
              <p className="mt-1 text-[10px] text-muted">Bar = mean predicted probability in bucket; marker = observed positive-return rate.</p>
            </section>
          )}

          <section className="rounded border border-border bg-raised/30 p-3">
            <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">Model details</h3>
            <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
              <Detail label="Feature schema" value={card.featureSchemaVersion} />
              <Detail label="Training cutoff" value={card.trainingCutoff ? fmtDateTime(card.trainingCutoff, tz) : "N/A (transparent baseline, no fitted parameters)"} />
              <Detail label="Intrabar refresh" value="Off by default (finalized bars only)" />
              <Detail label="Forecast intervals" value="1m → 5/15/30m · 5m → 15/30/60m" />
              <Detail label="Equity session rule" value="Regular hours only; horizons crossing the close abstain; no overnight returns" />
              <Detail label="Determinism" value="Same bars in → identical forecast out (causal, unit-tested)" />
            </dl>
          </section>

          <section className="rounded border border-warning/30 bg-warning/5 p-3">
            <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-warning">Limitations</h3>
            <ul className="list-disc space-y-0.5 pl-4 text-muted">
              {card.limitations.map((l) => (
                <li key={l}>{l}</li>
              ))}
              <li>Regime shifts, news, halts, and liquidity changes are not anticipated by trailing statistics.</li>
              <li>Demo Mode history is synthetic; its scorecard is simulated and does not demonstrate real-market performance.</li>
            </ul>
          </section>

          <p className="text-[10px] text-muted">
            Probabilistic estimate, not a recommendation. Model performance varies; past or simulated results do not predict future results. Not investment advice.
          </p>
        </div>
      )}
      <div className="mt-4 flex justify-end">
        <Button onClick={() => setOpen(false)}>Close</Button>
      </div>
    </Modal>
  );
}

function Metric({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded border border-border bg-bg/60 px-2.5 py-2" title={hint}>
      <div className="text-[10px] text-muted">{label}</div>
      <div className="mono mt-0.5 text-sm font-semibold text-text">{value}</div>
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[10px] text-muted">{label}</dt>
      <dd className={cn("text-text")}>{value}</dd>
    </div>
  );
}
