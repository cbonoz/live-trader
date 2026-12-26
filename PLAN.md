# LiveTrader Build Plan

Maps `PROMPT.md` phases to concrete tasks. Updated as work progresses.

## Stack decisions (see docs/adr/0001-stack-and-boundaries.md)

- Runtime: **Bun 1.3** (user direction; replaces Node on the server).
- Backend: **Elysia 1.4** single long-lived server (`apps/server`) with built-in `.ws()`, REST under `/api/v1`, health/metrics, static SPA serving in production.
- Frontend: **Vite + React 19 + TypeScript SPA** (`apps/web`), Tailwind v4, Zustand workspace state, TanStack Query for REST, `lightweight-charts` v5 behind `packages/chart` `ChartAdapter`.
- Validation/contracts: **Zod v4** in `packages/contracts`, shared by server, web, replay, narrative.
- Database: **PostgreSQL 16** in Docker (Drizzle + `postgres-js`) with zero-setup local fallback **PGlite** (Postgres WASM, Drizzle migrator) when `DATABASE_URL` is unset so Demo Mode runs without Docker.
- ML: in-server TypeScript baseline `baseline_drift_vol` always on; optional Python FastAPI sidecar (`services/ml`) for candidate training/inference with fallback.
- Market data: **Demo provider** default; **Alpaca** adapter (Basic has IEX-only real-time stocks + free crypto 24/7). Tiingo not wired as a primary adapter in v1 (documented in ADR 0002).
- Analysis-only: no broker connection, no order placement, no trading simulator (paper trading removed at owner request).

## Phase checklist

### Phase 0 — Foundation
- [x] PLAN.md + ADRs
- [x] Monorepo workspaces, tsconfig, env example, gitignore
- [x] Postgres docker-compose + Dockerfiles + migrations + PGlite local fallback (Compose authored but not executed here: Docker not installed)
- [x] Elysia server boot with `/healthz`, `/readyz`, `/metrics`, config validation
- [x] Design tokens + app shell placeholders
- [x] scripts for dev/test/typecheck/lint/build

### Phase 1 — Data spine
- [x] `packages/contracts` Zod schemas + WS protocol + tests
- [x] `MarketDataProvider` interface; Demo provider (seeded virtual-session clock); Alpaca provider (REST + IEX/crypto WS)
- [x] Market calendar/session state machine (holidays, early close, DST, crypto 24/7) + tests
- [x] Bar aggregator: trades → 1m OHLCV, rollups 5m/15m/1h/1d, dedupe/late/gap handling + property tests
- [x] Tick router / market engine: quote cache, persistence, subscriptions, staleness
- [x] WS gateway protocol v1: hello, subscribe, set_interval, set_watchlist, quote/bar/indicators/forecast/session/heartbeat/resync + tests
- [x] REST: instruments/search, session, bars, quote, forecast, health

### Phase 2 — Focus Mode + active-trader MVP
- [x] Shell: top bar (symbol/search/status/connection/mode/replay), watchlist, quote header, chart, right rail, status strip
- [x] Command palette (⌘K) with local + provider search, symbol switching race safety
- [x] Watchlist multiplexed ~1 Hz quotes, sorting, add/remove, session badges, gap/rel-vol
- [x] Chart: candles, volume, timeframes, crosshair readout, go-to-latest, forecast cone, multi-pane indicators
- [x] Reconnect/resync behavior, stale/closed/pre/post/demo badges, first-run disclosure, data & licenses
- [x] Keyboard shortcuts (`[` `]` `1–5` `G` `R` `L` `F` `A` `Esc`)

### Phase 3 — Indicators & drawings
- [x] 24-indicator library (batch + incremental state API) in `packages/indicators`
- [x] Golden/incremental/edge tests
- [x] Server snapshot engine + Technicals summary + presets
- [x] Chart overlays/oscillator panes with add/remove/params persisted layout
- [x] Drawing tools (trendline, horizontal/ray, rectangle, channel, fib, text, measure) with persistence/undo-redo
- [x] Technicals tab with computed summaries + indicator list

### Phase 4 — Forecast system + READ
- [x] Baseline `baseline_drift_vol` (causal, session-aware abstain) + unit/no-lookahead tests
- [x] Forecast scheduler at finalized bar close, persistence, WS updates
- [x] Outcome grading + rolling scorecard + model card API/page
- [x] Forecast tab cards (probability, median/mean, 80% range in % and price, model/as-of/next update)
- [x] Forecast cone on chart (translucent band, median, endpoint), hidden for abstain/stale/closed
- [x] Deterministic READ narrative in `packages/forecast-narrative` + snapshot tests
- [x] ML sidecar `services/ml` (FastAPI, feature builder, training/eval CLI, walk-forward, champion rule) + fallback to baseline
- [x] Intrabar refresh off by default

### Phase 5 — Chart Recap
- [x] Replay engine deterministic (client replay clock; visible-bar recomputation with hidden warm-up bars; no wall clock/future data) + tests
- [x] Setup sheet (instrument/date/interval/session), availability + warm-up handling
- [x] Play/Pause/Step/seek/speed/restart/exit; keyboard controls
- [x] Point-in-time forecast artifacts only; missing message otherwise
- [x] Rule-triggered recap events (versioned rule set) + markers + list
- [x] Underlying what-if simulator server-side no-lookahead + UI + labels; options disabled

### Phase 6 — Alerts, multi-chart, polish
- [x] Paper trading removed end-to-end (schema, endpoints, UI, tests, docs) to focus on forecast & analysis
- [x] Analysis tab: evidence tally + grouped observations, forecast horizon comparison, key levels (VWAP/Bollinger/Donchian/pivots/volume profile), volatility metrics; shared with replay
- [x] Server-side alerts (price cross, % move, VWAP cross, RSI, MACD cross, volume spike, forecast prob) + cooldown/dedupe + alert center/toasts
- [x] Browser notifications optional (permission-gated)
- [x] Multi-chart mode up to 4 panes, focused pane live, secondary panes REST-polled ~1 Hz (crosshair/range sync not implemented in first pass)
- [x] CSV exports (orders/fills/recap what-if) where cheap
- [ ] Optional light theme / optional grounded LLM summary / options what-if — intentionally not implemented in first pass (options history unlicensed; LLM narration off by default)

### Phase 7 — Hardening
- [x] Rate limits, input validation, CSP/security headers, WS origin check, secret scan
- [x] `/metrics`, structured logs, latency measurements
- [x] Playwright E2E smoke (Demo Mode) + axe checks (if browser available)
- [x] README architecture/setup/env/limitations/screenshots, ADRs, baseline model card + candidate artifact/cards, license notes
- [x] Final checks: `bun run typecheck` pass; `bun run test` (serialized for timing-sensitive simulator tests) 57 pass / 0 fail; `bun run test:e2e` 10 pass; `bun run test:ml` 6 pass; `bun run build` pass; `bun run lint` passes with unused-identifier warnings

## Verification commands

```bash
bun install
bun run typecheck
bun test
bun run build
bun run dev            # server + web
```

Server-only: `bun run apps/server/src/index.ts` (Demo Mode by default; `MARKET_DATA_PROVIDER=alpaca` for Alpaca Basic).
