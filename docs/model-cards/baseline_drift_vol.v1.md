# Model card — `baseline_drift_vol.v1`

- **Status:** baseline (always served unless a candidate passes the champion rule)
- **Model key:** `baseline_drift_vol`
- **Instances:** `baseline_drift_vol.v1:us_equity:1m`, `:us_equity:5m`, `:crypto_spot:1m`, `:crypto_spot:5m`
- **Type:** transparent statistical baseline — no fitted ML parameters, no LLM.
- **Intended use:** personal research/education decision-support inside LiveTrader. Not investment advice. Probabilistic estimates only.

## What it computes

For an anchor bar closing at `asOf` and horizon `h` minutes:

- **Direction probability `directionProbUp`** = `P(close(t+h) > close(t))`: Laplace-smoothed trailing up-rate `(wins + 1) / (n + 2)` over the last `n ≤ 500` causal trailing `h`-minute simple returns.
- **Quantiles `p10 / p50 / p90`**: empirical quantiles of the same trailing `h`-minute simple return distribution (linear interpolation).
- **`expectedReturnBps`**: arithmetic mean of the trailing returns × 10,000.
- **`anchorPrice`**: close of the last finalized anchor bar; `asOf` = that bar's close time (UTC ms).
- **`sampleSize`**: number of trailing return samples used (or bars still needed when abstaining with `insufficient_data`).
- **`trainingCutoff`**: equals `asOf` (the latest data timestamp used).

All inputs are bars with close time ≤ `asOf`; future rows are filtered out before computation and a unit test mutates every future bar to prove output identity (no lookahead).

## Rules and abstains

- **Equities:** regular trading hours only. Trailing returns never span a session boundary (no overnight returns). Horizons whose end would cross today's regular close return `abstain` with reason `horizon_crosses_close`. When the session is closed/pre/post, forecasts abstain with `market_closed`. A minimum of 30 trailing samples is required; otherwise `insufficient_data` with the number of bars still needed. Zero trailing volume over the last 20 bars abstains with `liquidity`. Stale server-side feed returns `stale_data`.
- **Crypto:** 24/7, UTC-day sessions, horizons may cross UTC midnight. Same minimum-sample and liquidity gates.
- **Intervals/horizons:** `1m → 5m, 15m, 30m`; `5m → 15m, 30m, 60m`. Other chart intervals show “Forecasts are available on 1m and 5m charts.”
- **Intrabar refresh:** off by default (`FORECAST_INTRABAR_ENABLED=false`). Forecasts update only at finalized bar close (after the late-trade watermark).
- **Fallback:** in `FORECAST_MODEL_MODE=ml_if_champion`, if the optional ML sidecar is unreachable/times out/returns an invalid payload, the server serves this baseline for that horizon with `fallback: true` (shown as “fallback to baseline” in the model line) and logs `forecast_ml_fallback`. It never blocks ticks or blanks the UI.

## Evaluation and scorecard

- **Live grading:** when `asOf + h` completes and the target bar is finalized, the server writes one immutable outcome: realized simple return, `directionCorrect`, `insideP10P90`. Grading is idempotent (`forecast_outcomes` PK on forecast id).
- **Scorecard API/UI:** `/api/v1/scorecards` and Forecast → “Track record & model card” show only graded out-of-sample forecasts: sample size, direction accuracy, Brier score, mean pinball loss over p10/p50/p90, 80% interval empirical coverage, rolling sessions covered, and a calibration table (predicted P(up) buckets vs observed up-rate). If no outcomes exist yet, the UI says so; nothing is fabricated.
- **Champion rule:** a candidate (`gbm_v1`, see `docs/model-cards/artifacts/*`) replaces the baseline only if it beats the baseline out-of-sample on **Brier score AND pinball loss** with 80% interval coverage in **[0.75, 0.85]**. Otherwise the baseline is served and its own card is shown.
- **Demo Mode note:** demo history is synthetic/seeded; graded demo outcomes are simulated and are not evidence of real-market performance.

## Known limitations

- Trailing statistics do not anticipate regime shifts, news, halts, liquidity evaporation, or scheduled events.
- The baseline is intentionally simple and may underperform a well-calibrated ML candidate; it is a benchmark, not a promise of edge.
- Equity forecasts deliberately exclude overnight risk by abstaining near the close; they say nothing about the next session's gap.
- Calibration in live use is unknown until enough outcomes accumulate; coverage may deviate from the nominal 80% in small samples.
- Demo Mode prices and forecasts are synthetic; Alpaca Basic data is IEX-only single-venue (not consolidated NBBO), which can bias volume/liquidity-based readings.
- No LLM generates or rewrites numeric forecasts. The READ narrative is deterministic and computed only from structured values (`packages/forecast-narrative`).

## Data rights

See `docs/adr/0002-data-provider-entitlements.md`. Personal, non-commercial, single-owner use only; vendor feeds must not be redistributed. No options-chain history is licensed, so options what-if is disabled and option prices are never synthesized.
