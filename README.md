# LiveTrader

A personal, single-owner, local-first active-trading **research workbench**: real-time charting, 24 deterministic indicators, probabilistic short-horizon forecasts with a deterministic “READ” narrative, deep deterministic analysis, Chart Recap replay with what-if analysis, and server-side alerts.

> **Boundary (analysis-only):** decision-support, charting, forecasting, and replay analysis only. **No broker connection, order placement, or trading simulation exists** — paper trading was explicitly removed to focus on forecast and analysis quality. Forecasts are probabilistic, experimental, and can be wrong. **Not investment advice.** Personal research tool.

![Live focus view](docs/screenshots/live-focus.png)

More screenshots: [Analysis](docs/screenshots/analysis.png) · [Technicals](docs/screenshots/technicals.png) · [Replay / Recap](docs/screenshots/replay-recap.png) · [Replay what-if](docs/screenshots/replay-whatif.png)

---

## Why “Demo Mode” exists (and why the app is not itself a demo)

There are two independent axes:

1. **Data source mode** — `demo` vs `alpaca`. Demo Mode is a **labeled simulated market-data source** (seeded prices on a virtual clock) used for automated tests, offline development, and a zero-key fresh-clone experience. It is **not** about paper trading or execution. When `MARKET_DATA_PROVIDER=alpaca`, the UI shows **no DEMO banner**; the freshness pill reads the exact entitlement label (`Real-time · IEX only` on Alpaca Basic). On a closed market it shows `CLOSED` with the last session data, not fake ticks.
2. **Analysis-only app** — there is no paper-trading or order-placement feature: paper trading was removed end-to-end (UI, API, schema, docs) so the product focuses solely on forecasting, analysis, replay, and alerts. No broker connection exists.

This repo's local `.env` is set to `MARKET_DATA_PROVIDER=alpaca` with the supplied Alpaca paper-account keys (used for **market data reads only**; this app never calls trading/order endpoints). Automated tests explicitly override `MARKET_DATA_PROVIDER=demo` so CI never depends on market hours or vendor quotas. Fresh clones without a `.env` default to `demo` so `bun run dev` works immediately; the banner then says “Simulated demo data — not real market prices.” Nothing simulated is ever labeled live.

---

## Stack (as adopted)

| Layer | Choice |
|---|---|
| Runtime / package manager | **Bun 1.3** (server + workspace tooling) |
| Backend | **Elysia 1.4** — single long-lived process serving `/api/v1`, `/ws`, `/healthz`, `/readyz`, `/metrics`, and the built SPA |
| Validation / contracts | **Zod v4** in `packages/contracts` shared by server, web, narrative, replay |
| Frontend | **Vite 8 + React 19 + TypeScript**, React Router, Tailwind CSS v4, Zustand, TanStack Query |
| Charting | **lightweight-charts v5** behind `ChartAdapter` (`packages/chart`), attribution logo enabled |
| Indicators | 24 deterministic indicators, batch + incremental state API (`packages/indicators`) with golden/incremental/edge tests |
| Forecast narrative | deterministic READ generator (`packages/forecast-narrative`) |
| Database | **PostgreSQL 16** in Docker (Drizzle + postgres-js); zero-setup **PGlite** fallback when `DATABASE_URL` is unset |
| ML | always-on in-server baseline `baseline_drift_vol`; optional **FastAPI/scikit-learn** sidecar in `services/ml` with automatic fallback |
| Tests | `bun test` (unit/integration/property), **Playwright** + **@axe-core/playwright** E2E, **pytest** ML |

See [docs/adr/0001-stack-and-boundaries.md](docs/adr/0001-stack-and-boundaries.md) for why Bun + Elysia replaced the brief's Node/Fastify default, and [docs/adr/0002-data-provider-entitlements.md](docs/adr/0002-data-provider-entitlements.md) for provider entitlements and data-license notes.

---

## What works in this first pass

- **Focus Mode workspace:** top bar with search/status/freshness/connection/mode pills; watchlist with throttled ~1 Hz multiplexed quotes, sort (manual / % change / relative volume), session badges, gap %, relative volume, quality dot; quote header with last/change/bid-ask/spread/day OHLCV/volume/VWAP/ATR%/as-of and tick flash; bottom status strip with crosshair OHLCV and persistent disclaimer.
- **Chart:** candles/line, 1m/5m/15m/1h/1d, volume pane, log scale toggle, up to three oscillator panes, overlays, crosshair readout, “Jump to latest”, resync/reconnect banners, forecast cone overlay (SVG anchored via chart coordinate APIs).
- **Drawing tools:** trendline, horizontal line, ray, rectangle, parallel channel, Fibonacci retracement (0, .236, .382, .5, .618, .786, 1 with reversal), text note, measure tool (Δprice, %, bars, elapsed). Server-persisted (`/api/v1/drawings`) with optimistic version checks, edit mode (select, drag anchors, Delete, arrow nudging), undo/redo, lock/hide all, clear-all confirmation, reload persistence anchored to time+price.
- **Indicators:** all 24 implemented (`packages/indicators`) with batch and incremental APIs, null warm-up, session-aware VWAP/Volume Profile/Pivots, golden/snapshot/incremental/property-style tests. Indicator manager with six presets (Intraday Active, Trend, Momentum, Volatility, Minimal, Clean), search, parameter form validation, max-three-oscillator-pane enforcement, hide/remove/color; layout persisted server-side (`/api/v1/layouts/default`) + locally.
- **Analysis tab:** deterministic evidence tally (counts of upward/downward/neutral observations across Trend, Momentum, Volatility, and Participation with an explicit “scan aid, not a signal or probability” disclaimer), grouped observation rows (price vs VWAP/EMA9/EMA21, SMA20 vs SMA50, SuperTrend, ADX with ±DI, RSI, MACD histogram, Stochastic, ROC, AO, ATR%, Bollinger bandwidth/%B, volume vs 20-bar average, OBV, MFI, CMF), a **forecast horizon comparison** table (P(up), bias, median, 80% range, range width in %/price, range width × ATR, sample size, plus abstain rows), **key levels & distance from last** (session high/low/open/prior close, VWAP, Bollinger, Donchian, classic Pivot P/R1–R3/S1–S3, Volume Profile POC/VAH/VAL; nearest levels highlighted ≤0.15%), and **volatility & range** metrics (ATR$/%, Bollinger bandwidth/%B, session range, gap, 20-bar realized vol, 20-bar range position). The same panel is available inside replay, computed only from bars and point-in-time forecasts at the cursor.
- **Technicals tab:** computed trend/structure/momentum/volatility/volume lines with rule IDs, conditions-met observations (no buy/sell labels), active indicator list with values/state/warm-up/forming-vs-closed basis, include-forming toggle.
- **Forecast tab:** Experimental chip; per-horizon cards with probability + bias vocabulary, 50% marker bar, median/mean, 80% range in % and price, model/version/as-of/training cutoff/sample size, “Why this estimate?”; honest abstain/insufficient/market-closed/stale/demo states; READ narrative with copy button (includes timestamp/model/disclaimer); “Show forecast on chart” toggle; **Track record & model card** modal with graded-out-of-sample scorecard, calibration buckets, limitations, champion-rule explanation.
- **Forecast cone:** translucent p10–p90 band, median line, endpoint marker and labels; hidden when market closed, stale, or no `ok` forecast; main cone uses the furthest valid horizon.
- **Market closed behavior:** CLOSED badges + next-open countdown, frozen equity quote (no fake ticks), no active equity cone, Forecast tab abstains with “Market closed — forecasts resume after the open once the first 1m bar finalizes.”, crypto continues 24/7 with 24/7 forecasts, mixed watchlist mutes equities while crypto updates, and Analysis remains available on the finalized snapshot.
- **Forecasts:** causal in-server `baseline_drift_vol`; session-aware abstain rules; persisted versioned forecasts; outcome grading idempotently once horizons complete; rolling scorecard; ML sidecar mode calls `POST /predict` and falls back to baseline with `fallback: true` and a logged `forecast_ml_fallback` when unavailable/timeout/invalid.
- **Chart Recap replay:** setup sheet with availability/default completed session, 1m/5m, regular session; paused start 15 minutes into session; play/pause, step, 5 speeds (1×, 2×, 5×, 15×, 30×), scrubber, restart, session-complete state; warm-up bars excluded from display but included in indicator math; point-in-time forecasts only from stored/walk-forward artifacts (missing → “No historical forecast available for this bar”, no cone); deterministic rule-triggered study events (RSI 30/70, close/VWAP, EMA 9/21, MACD cross, ATR expansion, forecast P≥60%/≤40%, 5m opening-range breakout) with markers/list/family filters; Recap and Technicals tabs; no live subscriptions for the replay pane.
- **What-if simulator:** hypothetical study of a rule-triggered event only (no account, no orders, no P&L ledger) — server-side no-lookahead fills at next bar open + slippage, bars/target-stop/manual exit, stop-first same-bar ambiguity, fees/slippage disclosed, MFE/MAE, persistent hindsight banner, CSV export; options what-if disabled with explanation and never synthesized.
- **Alerts:** server-evaluated price cross, % move, VWAP cross, RSI(14) threshold/cross, MACD cross, volume spike, forecast P(up) threshold; one-shot or cooldown repeat; dedupe keys; persistent log; in-app toasts + optional browser notifications; no triggers on stale/closed data; replay never fires live alerts.
- **First-run disclosure modal**, footer trust copy, Settings → Data & Licenses (provider, exact entitlement, attribution, limitations, license notes, env names only), Settings → Shortcuts (with color-vision-deficiency blue/orange mode), Settings → About & Disclosures.
- **Multi-chart mode:** focused pane streams live; up to 3 secondary panes poll REST at ~1 Hz with lightweight rendering; click a pane header to focus it; remove panes.
- **Security:** binds `127.0.0.1` by default; CSP/security headers; local-only CORS/WS origin check; Zod validation on REST/WS; frame size/rate limits; no secrets in client bundle/logs; no broker order endpoints exist; `.env` gitignored.

---

## Quick start

Requirements: **Bun ≥ 1.3** (https://bun.sh). Docker is optional (PostgreSQL + containerized run).

```bash
bun install
cp .env.example .env        # edit if you want Alpaca or Postgres; Demo Mode works with no keys
bun run dev                 # API/WS on http://127.0.0.1:4310 + Vite web on http://127.0.0.1:5173
```

Open http://127.0.0.1:5173. For a production-style single origin:

```bash
bun run build               # builds apps/web/dist
bun run start               # Elysia serves API + WS + built SPA at http://127.0.0.1:4310
```

With **Alpaca** real data: put `ALPACA_API_KEY` / `ALPACA_API_SECRET` in `.env` and set `MARKET_DATA_PROVIDER=alpaca`. On Alpaca Basic the UI labels the feed **`Real-time · IEX only`** (single venue, ~2% of consolidated volume; not NBBO). Crypto is 24/7 via Alpaca. With no `DATABASE_URL` the server uses a local PGlite file DB (`./data/pglite`) and runs migrations automatically.

### Docker Compose (Postgres 16 + server + optional ML sidecar)

```bash
docker compose up --build
# app: http://127.0.0.1:4310   (published on localhost only)
# ML sidecar: http://127.0.0.1:8010 (optional; FORECAST_MODEL_MODE=baseline by default)
```

`docker-compose.yml` defines `postgres`, `server` (single Bun image that builds the SPA and runs migrations at boot), and `ml`. To use real-time data in Compose, export `MARKET_DATA_PROVIDER=alpaca`, `ALPACA_API_KEY`, `ALPACA_API_SECRET` before `docker compose up` (or use a `.env` in the Compose project root — Compose substitutes those variables). Compose was authored but not executed in this environment (Docker is not installed on the build machine); Dockerfiles follow standard `oven/bun:1.3` and `python:3.12-slim` images.

### Configuration (`.env.example`; names only, never commit secrets)

`HOST` (default `127.0.0.1`), `PORT` (`4310`), `APP_TIMEZONE`, `MARKET_DATA_PROVIDER` (`demo` | `alpaca`; `.env.example` defaults to `demo`, this machine's `.env` is set to `alpaca`), `ALPACA_ENDPOINT`, `ALPACA_DATA_ENDPOINT`, `ALPACA_API_KEY`, `ALPACA_API_SECRET`, `TIINGO_API_KEY` (documented, unused in v1), `DATABASE_URL` (unset → PGlite at `PGLITE_DIR`), `FORECAST_ENABLED`, `FORECAST_INTRABAR_ENABLED` (default false), `FORECAST_MODEL_MODE` (`baseline` | `ml_if_champion`), `ML_SERVICE_URL`, `ML_TIMEOUT_MS`, `DEMO_SEED`, `DEMO_VIRTUAL_START`, `DEMO_VIRTUAL_SPEED`, `DEMO_SCENARIO` (`open` | `closed` | `premarket`), `DEFAULT_INSTRUMENT`, `DEFAULT_WATCHLIST`, `DISABLE_WS_ORIGIN_CHECK` (tests/dev only).

---

## Architecture

```
apps/
  server/   Elysia: REST + /ws gateway + ingestion/aggregation + indicators snapshot +
            forecast scheduler/outcomes + analysis + replay/what-if + alerts
  web/      React SPA: ChartAdapter canvas + overlay SVG (cone/drawings) + rail tabs + replay workspace
packages/
  contracts/           Zod schemas, WS protocol v1, REST envelopes
  indicators/          24 deterministic indicators (batch + incremental state API) + golden tests
  forecast-narrative/  Deterministic READ narrative + copy builder + tests
  chart/               lightweight-charts v5 ChartAdapter wrapper
services/
  ml/       Optional FastAPI + scikit-learn training/evaluation/inference sidecar
infra/      Dockerfiles; apps/server/drizzle holds SQL migrations + meta
docs/       ADRs, model cards, performance notes, screenshots
scripts/    dev runner, smoke, benchmark
```

**Server modules (`apps/server/src`):** `config`, `db` (schema/client/migrate), `calendar/marketCalendar` (NYSE holidays, early closes, DST-safe zoned conversions, session phases, crypto 24/7), `marketdata/{types,demo,alpaca,factory}` (provider abstraction), `aggregation/aggregator` (trade → 1m bars → 5m/15m/1h/1d rollups, dedupe, late corrections, gap detection), `engine/marketEngine` (single owner per instrument: tick router, quote cache, bars, indicator snapshots, forecast scheduling, outcome grading, watchlist relative volume), `forecasts/{baseline,mlClient}`, `replay/service` (session loader, walk-forward demo artifacts, stored live artifacts, events, what-if), `alerts/service`, `ws/gateway` (protocol v1, per-connection seq/resync, watchlist batches), `http` routes in `app.ts`, `index.ts` entry.

**Data flow:** vendor REST/WS → provider adapter → normalizer/validator → `BarAggregator` → `MarketEngine` event emitter → WebSocket gateway (browser) and internal listeners (indicator snapshot, forecast scheduler, outcome grading, alert evaluation, persistence). Browser never talks to a vendor; credentials stay server-side.

**WebSocket protocol v1:** `hello`, client `subscribe` / `unsubscribe` / `set_interval` / `set_watchlist` / `ping`; server `subscribed`, `quote`, `bar_update`, `bar_close`, `bar_correction`, `indicators`, `forecast`, `session`, `watchlist_quotes`, `alert_event`, `heartbeat`, `resync_required`, `error`. Symbol-scoped frames carry a monotonically increasing `seq` per connection/instrument; client detects gaps, drops stale frames, and triggers REST resync. Focus mode holds at most one full subscription per connection; watchlist quotes are batched at ~1 Hz.

**REST (representative):** `/healthz`, `/readyz`, `/metrics`, `/api/v1/status`, `/api/v1/instruments/search`, `/api/v1/instruments/:id`, `/api/v1/session/:id`, `/api/v1/bars/:id`, `/api/v1/quote/:id`, `/api/v1/indicators/:id`, `/api/v1/technicals/:id`, `/api/v1/forecast/:id`, `/api/v1/models/:version`, `/api/v1/scorecards`, `/api/v1/drawings*`, `/api/v1/layouts*`, `/api/v1/watchlists*`, `/api/v1/alerts*`, `/api/v1/recap/:id/availability`, `/api/v1/recap/:id`, `/api/v1/recap/what-if`. Responses use `{ data, meta? }`; errors use `{ error: { code, message, details?, retryable, requestId } }`.

**Database tables:** instruments, instrument_aliases, bars, drawings, layouts, watchlists, watchlist_items, settings, forecasts, forecast_outcomes, model_registry, recap_events; alerts, alert_events, audit_events. Migrations live in `apps/server/drizzle`. PGlite is the default local driver; set `DATABASE_URL` for PostgreSQL 16.

---

## Market data, entitlements, and honesty labels

| Provider / mode | What it supplies | UI label | Notes |
|---|---|---|---|
| **Demo** (default in `.env.example`, used by tests) | Seeded deterministic prices on a virtual clock; equities on a simulated RTH session, crypto 24/7 | `DEMO · SIMULATED` + banner | Never labeled live. `DEMO_SCENARIO=closed` / `premarket` exercise closed-market UI. |
| **Alpaca Basic** (this machine's `.env`) | Real-time IEX-only stock WS trades/quotes + 1m IEX bars/snapshots; crypto REST + WS 24/7; calendar/clock/assets | `Real-time · IEX only` (equity), `24/7` crypto | Single venue, not consolidated NBBO; IEX-only volume/VWAP; 30 WS symbols; SIP real-time rejected with `409 insufficient subscription` (verified live). Upgrading to Algo Trader Plus ($99/mo) or switching `feed` enables SIP + label `Real-time · SIP (all US exchanges)`. |
| **Tiingo Starter** (key verified, not wired as primary in v1) | 24x5 consolidated **derived** reference prices (REST/WS), EOD/intraday history (volume opt-in), crypto REST/WS; free caps 50 req/hr, 1k/day, 500 symbols/mo, 1 GB/mo | n/a in v1 | See ADR 0002. Kept server-side; not blended into the IEX candle series. |

Live verification performed with the supplied Alpaca paper keys: paper account active; IEX WS authenticated and subscribed; SIP WS returned `409 insufficient subscription`; crypto WS authenticated; REST IEX bars/snapshots, crypto bars/snapshots, calendar/clock/assets all 200. On Saturday 2026-12-26 the live app correctly showed `CLOSED`, last session IEX bars/quote, honest market-closed forecast abstains, and live crypto quotes (13 WS quotes in ~12 s probe). The Alpaca paper-account keys authenticate the data API only; no trading/order endpoints are called.

---

## Forecasts, model cards, and ML workflow

- **Baseline:** `baseline_drift_vol` — see [docs/model-cards/baseline_drift_vol.v1.md](docs/model-cards/baseline_drift_vol.v1.md). Always available in-server; causal; session-aware abstains; no ML parameters.
- **Candidate training/evaluation:** `services/ml` (FastAPI + scikit-learn). Train with synthetic demo data or a CSV of bars:

```bash
cd services/ml
uv sync                       # or: uv run --with ... implicit via pyproject
uv run python train.py --out ../../docs/model-cards/artifacts --horizons 5,15,30 --interval 1m --asset-class us_equity
uv run pytest -q              # 6 tests pass
uv run uvicorn app.main:app --host 127.0.0.1 --port 8010
```

Training is time-ordered walk-forward with a purge gap ≥ horizon bars between train/calibration/test, calibration-slice conformal widening for 80% coverage, and automatic champion selection (must beat baseline Brier score AND pinball loss with coverage 0.75–0.85). A run on synthetic demo data (2,600 bars) was evaluated: candidate lost to the baseline on Brier/pinball for 5m/15m/30m, so `champion=false` and the baseline remains served — the honest outcome. Artifacts/metrics/model cards are in `docs/model-cards/artifacts/`.

- **Serving rule:** `/predict` refuses to serve non-champion artifacts (`409`). The server only calls the sidecar when `FORECAST_MODEL_MODE=ml_if_champion`; timeout/error/invalid payload falls back per horizon to the baseline with `fallback: true`, shown in the model line and logged as `forecast_ml_fallback`.
- **No lookahead:** baseline unit tests mutate/randomize all bars after `asOf` and assert identical forecasts; ML feature/model tests do the same. Forecast IDs include `(instrumentId, interval, asOf, horizonMinutes, modelVersion)` and DB unique constraints enforce idempotency.
- **Outcome grading:** executed on subsequent bar closes; idempotent insert; scorecard reads only graded outcomes. Empty scorecard says “No graded outcomes yet” — never fabricated metrics.
- **READ narrative:** deterministic in `packages/forecast-narrative`; probability bands per spec; avoids prohibited certainty/advice words (tested); includes 80% range %/price, technical context, next update, disclaimer.

---

## Testing & verification (first-pass results)

```bash
bun run typecheck      # all workspaces + scripts: pass
bun run lint           # oxlint: passes (remaining warnings are unused identifiers; see Known limitations)
bun run test           # bun test --timeout 30000 --max-concurrency=1 packages apps/server/src: 57 pass, 0 fail
bun run test:e2e       # builds web then Playwright (starts demo + closed demo servers): 10 pass, 0 fail (~39s)
bun run test:ml        # cd services/ml && uv run pytest -q: 6 pass
bun run build          # tsc + vite build: pass
bun run smoke          # against a running server (BASE_URL default http://127.0.0.1:4310)
```

- **Unit/integration (`bun test`, 57 tests):** contracts; 24 indicators (golden, incremental == batch at every bar, warm-up nulls, edge cases flat/zero-volume/all-down, session resets); calendar (holidays, observed rules, early closes, DST, half-day, crypto UTC); aggregator (trades→bars, duplicates, late corrections, out-of-order, rollups, gap detection, randomized property tests with fast-check); baseline (no-lookahead mutation, abstains, crypto 24/7, 5m, insufficient data, determinism); narrative snapshot/prohibited-word tests; server integration (REST, WS protocol v1 subscribe/interval switch/focus replacement/errors/origin, metrics/headers); features (closed market + crypto/equity divergence + removed paper endpoints return 404, alerts CRUD/trigger/dedupe/pause/delete incl. forecast alert, replay availability/determinism/events/what-if no-lookahead, outcome grading + scorecard, ML fallback, drawings/layouts/watchlists CRUD).
- **Playwright E2E (10 tests, 1440×900 unless resizing):** onboarding + demo honesty + live quote ticks + chart canvases + forecast cards/READ/cone; palette search/focus/timeframe hotkeys/watchlist hop/unknown symbol; Technicals + indicator manager add/validate/preset/persistence/reload; drawing create/edit/delete/undo/clear/reload persistence; READ copy/model card/settings licenses & disclosures; alerts create/trigger/dedupe/pause/delete; Analysis tab (evidence tally, observations, forecast horizon comparison, key levels, volatility, no order UI/endpoints); full replay flow (setup, controls, scrubber, determinism, point-in-time forecast/cone, events, replay Analysis tab, what-if bars + target/stop, session complete, exit); closed-market behavior (frozen equity quote, crypto updating, abstains, no cone, analysis usable, no Paper tab); axe accessibility scan on core page (no serious/critical violations) + keyboard focus + 1280/1100/900 responsive checks.
- **ML (`pytest`, 6 tests):** causal feature invariance under future mutation, forward-label alignment/purge, warm-up handling, training artifacts + metrics + champion rule, causal prediction + bounds, FastAPI `/predict` contract incl. 409 for non-promoted/missing.
- **Performance:** see [docs/PERFORMANCE.md](docs/PERFORMANCE.md) — REST p95 ≤ ~32 ms localhost; 10 concurrent WS clients: p95 ping RTT 9.4 ms; aggregator processes 50,000 trades in ~8.1 s (≈7.4× the 50k events/min stress target).
- **Live Alpaca checks (manual, not in CI):** described above; market-closed behavior and live crypto quotes verified.

---

## Known limitations / not in this first pass

- **Optional light theme, optional grounded LLM narration, options what-if** are intentionally not implemented (LLM narration is off by default in the brief; options chain history is unlicensed and is disabled with explanation).
- **Replay** recomputes indicators on the main thread in the browser (no Worker/checkpoint engine yet) and runs only regular-session bars; extended/all replay coverage is API-accepted but loads regular bars.
- **Indicator rendering:** all 24 indicators are implemented/tested and selectable; Volume Profile plots POC/VAH/VAL lines on the chart (the histogram is computed and exposed in indicator meta but not drawn as right-side bars yet).
- **Multi-chart:** secondary panes poll REST at ~1 Hz and are read-only; crosshair/visible-range sync between panes is not implemented. The focused pane is fully real-time.
- **Tiingo** is verified/documented but not wired as a primary adapter (ADR 0002); real-time Alpaca on Basic is IEX-only single-venue, so volume/VWAP are IEX-only. Upgrading to Algo Trader Plus switches to SIP once adapter `feed` is set to `sip` (label updates automatically).
- **Calendar:** algorithmic NYSE holidays + early closes (day after Thanksgiving, Christmas Eve, July 3 when applicable) and DST; unscheduled closures (e.g., national days of mourning) are not included.
- **Alerts:** only RSI(14) and 20-bar volume average are supported for those alert kinds (parameters validated); missed crossings while the server is offline are not fired retroactively (crossing alerts need an observed prev→current transition); one-shot/cooldown dedupe is enforced via unique keys. Browser notifications are optional/permission-gated; no email/SMS.
- **Docker Compose** was authored/validated by inspection only (Docker not installed on this machine).
- **Lint** passes with unused-identifier warnings (not errors); dead-code cleanup is pending.
- **Paper trading was removed** at the owner's request; the DB now holds only forecast/analysis/workspace/alert data. A follow-up migration (`0001_daffy_leopardon.sql`) drops the former paper tables from existing local databases.
- **2-hour memory soak** not run; 10-client/8s WS run + 50k-trade aggregator benchmark run instead (documented).
- **Live crypto trade prints** on the Alpaca data feed were sparse during a short Saturday probe (quotes arrived; no trade prints in 8 s), so live crypto bar formation wasn't observed in that brief window — demo mode exercises the same trade aggregation path continuously and provider WS trade normalization is unit-tested with fixtures.

---

## Personal-use security, privacy, and licensing

- Bind `127.0.0.1` by default; remote access only via Tailscale/WireGuard or an authenticated HTTPS reverse proxy. Never expose unauthenticated.
- `.env` is gitignored; `.env.example` contains names only. Vendor keys are server-only; client bundle and logs never receive them (secrets redacted from error output; CSP restricts sources).
- No signup/login/billing/teams; one local workspace. No third-party analytics or trackers.
- Data is for one person's own display/analysis. Do not redistribute vendor feeds. Making this multi-user or public requires new data licenses, auth/authorization, and legal review — treat it as a new project.
- Attribution: TradingView Lightweight Charts™ (Apache-2.0, logo/link visible); Alpaca market data attribution shown on Settings → Data & Licenses. Not affiliated with TradingView, any exchange, or the Reddit author who inspired the brief.

See [PLAN.md](PLAN.md) for the phase checklist and [docs/adr/](docs/adr/) for decisions.
