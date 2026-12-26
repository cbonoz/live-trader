# ADR 0001 — Stack, runtime, and product boundaries

- Status: Accepted
- Date: 2026-12-26

## Context

LiveTrader is a personal, local-first, single-owner active-trading workbench: real-time charts, 24 indicators, probabilistic short-horizon forecasts, deterministic replay, deep analysis, and server-side alerts. The owner explicitly removed paper trading from scope to focus on forecasting and analysis. It must run in Demo Mode with zero keys and label every data source honestly. `PROMPT.md` recommends Node/Fastify; the owner explicitly chose **Bun + Elysia** instead.

## Decisions

1. **Runtime: Bun 1.3** for the backend and workspace tooling. Bun runs TypeScript directly, provides native WebSockets to Elysia, built-in `bun test`, and fast installs. Frontend build (Vite) and Playwright/Vitest remain Node-driven where Bun compatibility is weaker; that is a tooling detail, not a runtime dependency for the shipped server.
2. **Backend: Elysia 1.4** (single long-lived process) serves `/api/v1`, `/ws`, `/healthz`, `/readyz`, `/metrics`, and the built SPA via `@elysiajs/static`. Elysia's `.ws()` uses Bun's native WebSocket server (typed handlers, pub/sub topics, drain for backpressure). We do not split a separate realtime gateway at one-user scale; module seams (`marketdata/`, `aggregation/`, `ws/`, `forecasts/`, etc.) keep the cut line clean if we ever do.
3. **Validation: Zod v4 contracts** in `packages/contracts` shared by server, web, narrative, and replay. Elysia routes accept manual Zod validation where useful; WS frames are parsed with Zod discriminated unions. Elysia's native TypeBox validator is not required.
4. **Frontend: Vite + React 19 + TypeScript SPA**, React Router, Tailwind CSS v4, Zustand (workspace state), TanStack Query (REST), custom external store for high-frequency market state so ticks never re-render the tree. Rejected Next.js: long-lived WS in route handlers is a poor fit for a local terminal.
5. **Charting: `lightweight-charts` v5** behind `ChartAdapter` in `packages/chart`. Attribution (TradingView logo/link) stays enabled. Candles + volume + up to three oscillator panes; drawings and forecast cone are our own primitives/overlay using chart coordinate conversions, anchored to time+price.
6. **Database: PostgreSQL 16** in Docker for production/local-full; **PGlite** (Postgres WASM, same Drizzle schema + migrations) as a zero-service local/demo fallback when `DATABASE_URL` is unset. System of record for bars, forecasts, outcomes, drawings, layouts, watchlists, alerts, model registry, audit events.
7. **ML:** always-on in-server TypeScript baseline `baseline_drift_vol`; optional Python FastAPI sidecar (`services/ml`) for candidate training/evaluation and inference. Server degrades to baseline on sidecar failure/timeout. No LLM generates numeric forecasts; deterministic READ narrative lives in `packages/forecast-narrative`.
8. **Analysis-only (no execution, no trading simulation):** the paper-trading feature was explicitly removed at the owner's request. There is no `ExecutionAdapter`, no order endpoints, no broker connection, and no order UI. Alpaca credentials are used **only** for market-data reads.
9. **Network posture:** bind `127.0.0.1` by default; no auth (single local owner). Remote access only via private overlay/VPN/auth reverse proxy. Secrets server-only, `.env` gitignored, `.env.example` names only.
10. **Modes:** Demo (default, seeded, clearly labeled), Live (provider freshness label — Alpaca Basic is "Real-time · IEX only"), Market Closed/Pre/Post (calendar state machine), Replay (no live subscriptions). No silent fallback between data sources.

## Consequences

- We accept Bun's ecosystem gap risk (some Node-native tooling) in exchange for simpler runtime, native WS, and faster dev loop.
- Elysia's WS protocol is implemented explicitly on top of `.ws()`; we do not rely on `ws` npm package.
- Demo Mode has no external service dependency: PGlite file DB + seeded simulator. Docker Compose uses real Postgres and builds the same server.
