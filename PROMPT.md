# PROMPT.md — LiveTrader: A Personal Active-Trading Workbench (Real-Time Charting, Forecasts & Replay)

> **How to use this file:** Give this entire document to an AI coding agent as the product and engineering brief. It is written as direct instructions to the agent. Build a working, tested application in the order described in [§17 Delivery plan](#17-delivery-plan); do not stop at a design document, static mockup, or scaffold.

> **Scope:** Personal use, single user, local-first, for **active intraday trading** (fast symbol switching, 1m/5m focus, live tape, technicals, probabilistic forecasts, paper trading, and replay). It is **not** a multi-tenant SaaS build and does **not** place real-money orders in v1. Everything runs for one person on a laptop or a small always-on home machine. If you want to use it from another device, put it behind a private network such as Tailscale or an authenticated reverse proxy; do not expose it unauthenticated to the public internet.

> **Source note:** This brief is inspired by the Reddit post ["I was trying to replace my TradingView Subscription and ended up creating something so much more impressive"](https://www.reddit.com/r/TheRaceTo1Million/comments/1ytiab1/i_was_trying_to_replace_my_tradingview/) and its [crosspost](https://www.reddit.com/r/TheRaceTo10Million/comments/1yti9o5/i_was_trying_to_replace_my_tradingview/) (December 2026). The post describes a dashboard called "Chart Studio" with stocks, ETFs, Bitcoin, 20+ indicators, four charts on one screen, drawing tools, a "Chart Recap" replay mode for 1m/5m candles, and — per the author's comments — backtesting and a $10,000 paper-trading account. Those are the author's claims; they are unverified, and commenters raised legitimate concerns about data licensing, hindsight bias, promotion, and profitability claims. Treat the post as inspiration only. Do not copy its branding, assets, code, Discord, or private service, and do not scrape TradingView or any other provider.

### Answers at a glance

| Question | Short answer | Where specified |
|---|---|---|
| What tools can supply live price updates? | A provider adapter with **Demo Mode** built in; for personal active US-equity trading, **Alpaca Algo Trader Plus ($99/mo)** is the lowest-friction consolidated real-time starting point, **Massive Stocks Advanced ($199/mo)** is the premium US-tape option, **Twelve Data** or **Databento** are alternatives, and **Coinbase Advanced Trade public WebSocket** covers crypto. Your server normalizes vendor feeds and pushes to the browser over its own WebSocket. | [§7.1](#71-live-price-update-tools-provider-candidates) |
| What happens when the market is closed? | Explicit `Market Closed` mode: no fake ticks, frozen final session/indicators, no new equity forecasts, disabled equity paper orders, next-open countdown, session finalization/reconciliation, optional licensed extended-hours view; crypto continues 24/7. Replay always works. | [§4](#4-product-modes-and-global-state), [§7.7](#77-market-closed-pre-market-after-hours-and-crypto-behavior) |
| Which indicators are supported? | **24 deterministic indicators**: 11 overlays (SMA, EMA, VWAP, Bollinger, Keltner, Donchian, Ichimoku, PSAR, SuperTrend, Volume Profile, Pivot Points) and 13 panes (Volume, RSI, MACD, Stochastic, ATR, ADX, OBV, MFI, CCI, Williams %R, ROC, CMF, Awesome Oscillator), with exact defaults and rules. | [§9](#9-technical-indicator-library-24-indicators) |
| What does the projection look like in the UI? | A Forecast tab with per-horizon cards (probability up, median and mean move, 80% range in % and price, as-of/next-update, model version), an optional **translucent forecast cone** on the chart (p10–p90 band + median path), and clear abstain states. | [§8.4](#84-forecast-tab-projection-ui-and-text-output), [§10.6](#106-forecast-chart-cone) |
| Is there text output? | Yes. A deterministic, computed **"Read" narrative** in the Forecast tab ("Modest upward tilt across 5–15m… 5m 56% up, 80% range −0.21% to +0.37%… above VWAP and EMA 9… next update 10:32 ET"), technicals summary lines, rule/event descriptions, and model-card notes. An optional LLM summary may only rephrase computed JSON and is off by default. | [§8.4](#84-forecast-tab-projection-ui-and-text-output), [§10.7](#107-text-output-in-the-ui-deterministic-read-narrative-and-optional-grounding) |
| What tech stack is best? | **Vite + React + TypeScript SPA**, **Fastify + `@fastify/websocket`/`ws`** single Node server, **lightweight-charts v5** wrapped in a `ChartAdapter`, **PostgreSQL**, **Python FastAPI + LightGBM/scikit-learn** for models, **Vitest/Playwright/pytest**. Next.js is possible but not the best fit for a long-lived local WebSocket app; details and alternatives are in §5. | [§5](#5-recommended-technology-candidates-and-repository-layout) |

---

## 1. Role, mission, and product scope

You are the lead full-stack engineer, product designer, and ML engineer for **LiveTrader** (working title). Build a polished, **single-user, personal active-trading web application** that lets the owner lock onto **one symbol at a time** and watch price, volume, technical indicators, probabilistic short-horizon forecasts, session replay, and simulated paper P&L update from one coherent, real-time state.

**Core promise:** Open the local app before the bell, type `SPY`, and within seconds see a live chart that stays correct through disconnects and data gaps, a right-hand rail showing what the indicators currently say and what the model estimates (with honest uncertainty and a plain-English readout), fast keyboard-driven symbol/timeframe switching, and a replay mode that reconstructs any prior session bar by bar without lookahead.

**Who this is for:** one active trader — likely intraday equities/ETFs (SPY, QQQ, liquid names) plus crypto — running the app locally or on a personal machine. There is no signup, billing, team management, or multi-tenant isolation to build. One local workspace, one paper account, one set of drawings/watchlists/layouts. "Per user" in this document means the single owner/local profile.

**Boundary on trading:** v1 is a **decision-support, charting, forecasting, replay, and paper-trading tool**. It does not connect to a broker or place real orders. Keep execution behind an internal `ExecutionAdapter` boundary with only `PaperExecutionAdapter` implemented, so real broker execution could be added later as an explicit, separate project (§3).

**What "great" means here, in priority order:**

1. **Correctness before features.** A stale price, a duplicated candle, a forecast that peeks at future bars, or a wrong P&L number destroys trust faster than a missing indicator.
2. **Real-time feel for active trading.** Ticks update the quote header and forming candle immediately. Symbol switches, timeframe changes, and indicator toggles feel instant. Forecasts refresh automatically at bar close without blocking the chart or causing React re-render storms.
3. **Integrity.** Forecasts are explicitly probabilistic, evaluated out-of-sample, and allowed to abstain. Demo, delayed, stale, and replay data are always labeled and can never masquerade as live. "Live" requires a real-time entitlement from the data provider — free/delayed feeds are labeled as such.
4. **A focused, calm workspace.** One primary chart, one active symbol, keyboard-first workflow, clear hierarchy. Multi-chart is a secondary layout, not an excuse for clutter.
5. **Runs anywhere, immediately.** `docker compose up` plus the documented commands starts the app in **Demo Mode** with no vendor API keys. Real market data is enabled through provider adapters and credentials.

---

## 2. What we are building

| Source idea | What LiveTrader builds |
|---|---|
| TradingView-style replacement | A focused charting workbench for US equities, US ETFs, and major spot crypto pairs. Not full TradingView parity, not a clone. |
| Focus on one symbol with live price updates | **Focus Mode** is the default: one active real-time symbol subscription per session. REST loads history; WebSocket streams quote, forming bar, closed bar, indicator snapshot, forecast, and session status updates. |
| Stocks, ETFs, Bitcoin | Unified `Instrument` model with asset-class-aware trading calendars, sessions, tick sizes, and stale-data rules. Crypto trades 24/7; equities follow exchange holidays, DST, and early closes. |
| 20+ indicators | 24 deterministic, tested indicators in a shared library, available as overlays or oscillator panes, with one-click presets and saved settings. |
| 4 charts in one screen | **Multi-Chart Mode** (Phase 6): up to four panes with synchronized crosshair and visible time range. The focused pane streams live in real time; secondary panes refresh at a lower cadence unless explicitly focused. |
| Drawing tools | Trendline, horizontal line/ray, rectangle, parallel channel, Fibonacci retracement, text note, and price/time measure tool. Saved server-side, anchored to time + price, undo/redo, lock/hide. |
| "Chart Recap" replay | Deterministic 1m/5m session replay for any symbol and date: play, pause, step, scrub, speed controls, rule-based study events, point-in-time forecasts, and a what-if simulator. |
| Paper trading with $10,000 fake money | Separate simulated paper account (default $10,000, configurable). Market buy/sell only, realistic fees and slippage, positions, P&L, trade log, reset. No real broker connection. |
| "Predictions" applied to the UI in real time | A **Forecast Layer** (our extension, not something the post explicitly claims): calibrated probability of positive return, expected return, and an 80% interval for 5m/15m/30m/60m horizons, refreshed at bar close, shown as a card and an optional chart cone. Clearly labeled experimental and educational. |

**Regional and asset scope for v1:** US-listed equities and ETFs, plus spot crypto pairs such as `BTC-USD` and `ETH-USD`. No futures, options trading, forex, or international exchanges in v1. Options appear only in the optional historical what-if simulator in §11 and only when licensed historical options-chain data exists.

### 2.1 Built for active personal trading

Active trading is a workflow requirement, not just a tagline. In addition to the features above, v1 must make these fast and dependable:

- **Keyboard-first symbol hopping:** `⌘K`/`Ctrl+K` search; `[` / `]` or `Alt+↑/↓` jumps to previous/next watchlist instrument; `1–5` switches timeframes; `G` returns the chart to the latest bar; `F` toggles the forecast cone. No page reloads, ever, when switching symbol, timeframe, or mode.
- **Live focus list:** the watchlist shows last price, % change vs prior close, gap % from prior close at the open, relative volume vs the same time of day when history allows, session badge (`PRE`, `RTH`, `AH`, `CLOSED`, `24/7`), direction glyph, and data-quality dot. It is sortable (manual order, % change, relative volume) and its quotes update in batches at ~1 Hz without opening a full subscription per row.
- **Intraday timeframes first:** 1m and 5m are the default working timeframes; 15m, 1h, and 1d are one key away. `RTH` vs `Extended` session toggle is available when the provider entitlement supports pre-market/after-hours data, with shading and labels so extended-hours prints are never confused with regular-session prices.
- **Session readiness:** at startup and shortly before the next regular open, the server warms bars/indicator state for the focused symbol and watchlist, marks the session countdown in the top bar, and clearly shows when it is waiting for the opening print. A pre-open checklist widget is out of scope; simply make state obvious and recover automatically.
- **Alerts that run server-side:** price crosses level, % move, VWAP cross, RSI threshold/cross, MACD cross, forecast probability threshold, and volume spike. Evaluate on the server so alerts still fire when the browser tab is in the background or closed; deliver in-app + browser desktop notifications while open (email/SMS out of scope), with a dedupe/cooldown and a visible alert log. Alerts are observations, not auto-orders.
- **One-click-away paper ticket:** a compact Buy/Sell ticket is always available in the Paper tab (and optionally a collapsible dock) with quantity, estimated cost/fees, and confirmation. Never bind an order submission to an unmodified single key.
- **Graceful degradation under stress:** reconnects, stale feeds, provider entitlement errors, and slow ML inference must never freeze the chart; show status and keep the last good state clearly labeled.
- **Key intraday metrics at a glance:** last, change %, bid/ask/spread when available, day O/H/L/C, volume, VWAP, ATR%, and session state sit in the quote header. No need to hunt through tabs before reading the tape.
- **Personal-use licensing discipline:** the data license is for one person's own display/analysis. Do not redistribute feeds, expose raw vendor data to third parties, or commit API keys. If the app is made multi-user or public, treat that as a new project with business data licenses and auth.

---

## 3. Non-goals and hard boundaries

Do **not** build any of the following in v1:

- **Real-money order execution** or broker connections. v1 ships `PaperExecutionAdapter` only behind an `ExecutionAdapter` interface (`submitOrder`, `cancelOrder`, `getPositions`, `getAccount`); do not add broker credentials, live order buttons, margin, short selling in the paper account, or options order execution. Real broker execution would be a later, deliberate project with its own risk controls.
- **Multi-user SaaS features:** signup/login flows, teams, roles, billing/subscriptions, public sharing, or tenant isolation. This is a single-owner personal tool. (If remote access is wanted, use a private network or a simple authenticated reverse proxy rather than building auth into the app.)
- **Scraping, reverse-engineering, or redistributing** TradingView data or any vendor's protected endpoints. Use only providers whose terms and personal-use licenses permit your use case. Do not redistribute or resell vendor data.
- **Guaranteed returns, "accurate predictions," "professional trader signals," win-rate marketing, or claims that the app replaces a paid terminal.** Forecasts can be wrong and must say so. This is a personal tool, not a marketed product, but the UI must still be honest.
- **LLM-generated numeric forecasts or unconstrained AI commentary presented as analysis.** The primary text output is deterministic and computed from the data; any optional LLM summary (Phase 6) must be a grounded restatement of a fixed computed payload.
- **Native mobile apps, social feeds, news sentiment, fundamentals, or order-book depth heatmaps** in v1.
- **Fake live data.** If credentials are missing or a feed stalls, the product says **Demo**, **Delayed**, **Stale**, or **Market Closed**.
- **A real-time feed for every watchlist row.** Watchlist quotes are multiplexed and throttled ([§7.5](#75-subscription-rules)).

---

## 4. Product modes and global state

Every screen must make the current mode and data quality obvious through a persistent top-bar badge and status strip. Detailed closed-market behavior is specified in [§7.7](#77-market-closed-pre-market-after-hours-and-crypto-behavior).

| Mode | Trigger | Behavior |
|---|---|---|
| **Live** | Valid provider credentials + open market + fresh feed | Real-time quote/bar/indicator/forecast updates. "LIVE" badge plus the provider's actual data-delay status (e.g., "Real-time · SIP", "Real-time · IEX only", "Delayed 15 min"). |
| **Pre-market / After-hours** | Extended-hours entitlement and trades exist outside RTH | Labeled `PRE` or `AH` with times; optional Extended session view; panels and indicators state whether they include extended prints. Forecasts do not run outside RTH for equities in v1. |
| **Market Closed** | Instrument's market is closed | Last session data and finalized indicators remain usable. Quote header shows "Closed · last update 16:00 ET · opens in 2h 14m". No fake ticks, no new equity forecasts, paper equity orders disabled, chart finalized. See [§7.7](#77-market-closed-pre-market-after-hours-and-crypto-behavior). Crypto pairs never enter this mode. |
| **Replay / Recap** | Owner starts a replay session | Historical bars stream from a local replay clock. No live subscriptions are active for the replay pane. A prominent `REPLAY` badge, replay timestamp, and playback controls are always visible. |
| **Paper** | Always available as an account mode | Paper trading overlays the live or replay workspace. Orders are simulated; the account is labeled `PAPER` everywhere it appears. |
| **Demo** | No provider credentials, or `MARKET_DATA_PROVIDER=demo` | Deterministic simulated feed with a clear banner: "Simulated demo data — not real market prices." Demo mode must exercise every UI state, including forecast updates and replay. |

**Global rules**

- Only one mode can own the main chart at a time: Live Focus, Replay, or Multi-Chart (live).
- Pressing **R** or clicking **Replay** enters Replay for the current symbol; pressing **L** or clicking **Go Live** exits and resubscribes to the live feed.
- No forecast cone or value may render while data is stale unless dimmed and labeled with the last update time.
- Forecasts are hidden on 15m, 1h, and 1d charts in v1; show a quiet note: "Forecasts are available on 1m and 5m charts." Timeframes above 5m still show all indicators.
- **Data honesty:** a vendor's "free real-time IEX" or "15-min delayed SIP" entitlement is labeled precisely. Never show a bare `LIVE` chip when the underlying entitlement is single-venue or delayed.

---

## 5. Recommended technology candidates and repository layout

This is a personal, local-first, real-time web app. Optimize for one owner (plus an AI coding agent) shipping fast, with a small number of moving parts. Do not copy multi-tenant SaaS infrastructure into it.

### 5.1 Framework decision: Vite + React SPA (recommended) vs Next.js

| Option | Fit for this app | Trade-offs | Verdict |
|---|---|---|---|
| **Vite + React + TypeScript SPA** (React Router for routes) | Excellent: the app is a single workspace behind the local server; realtime state, canvas chart, and keyboard shortcuts are all client-side. | No SSR/SEO (irrelevant here). Serve the built static bundle from Fastify when running locally; use the Vite dev server during development. | **Recommended default.** |
| **Next.js (App Router) on a long-lived Node host or custom server** | Viable if you want Next.js conventions or already know it. | Next.js Route Handlers do **not** support long-lived WebSocket connections, and serverless hosts time out; you need a separate long-lived WebSocket server or a custom Node server. Chart modules must be client-only (`"use client"`, dynamic import with `ssr: false`). Adds framework complexity without helping a realtime local terminal. | Choose only if you specifically want the Next.js ecosystem; isolate the WS gateway. |
| **Next.js on a serverless/edge host** | Poor fit for the realtime half. | No long-lived WS in route handlers/serverless functions; you would still run a separate realtime server elsewhere. | Avoid. |

**Decision:** default to a **Vite SPA** served same-origin as the Fastify server. The server owns REST + WebSocket + ingestion; the browser is a client-rendered trading terminal. If an existing repo already uses Next.js, keep it, but put the realtime gateway in a separate long-lived Node process and keep all chart code client-only.

### 5.2 Library and tool candidates

| Layer | Recommended default | Alternatives / when to choose them | Notes |
|---|---|---|---|
| Runtime / package manager | Current **Node.js LTS**, **pnpm** workspaces, TypeScript strict mode | Bun if you accept its ecosystem gaps | Keep the server on Node for `ws`/Fastify maturity. |
| Frontend | **React + Vite + TypeScript**, React Router, **Tailwind CSS**, Radix UI primitives (shadcn/ui-style local components are fine) | Next.js (see §5.1); SvelteKit is workable but less familiar to most agents/libraries | Dark-first terminal UI; accessible primitives; no component-library monolith. |
| Client state / data fetching | **Zustand** for workspace state (focused symbol, interval, mode, layout), **TanStack Query** for REST cache/refetch; high-frequency tick/bar data lives in a dedicated store/chart adapter outside React render loops | Redux Toolkit if you prefer it; raw `useSyncExternalStore` is enough for the tick layer | Do not put every tick into React state; see §15. |
| Charting | **`lightweight-charts` v5** (Apache-2.0; attribution notice + TradingView link required via `attributionLogo` or equivalent) behind our `ChartAdapter` | **TradingView Advanced Charts**: free but gated by TradingView's license/application and attribution terms; ships 100+ indicators and 110+ drawing tools, heavier, less control over custom cones — choose only if you accept its terms/dependency. **Highcharts Stock**: commercial license (verify non-commercial eligibility), 40+ indicators and Stock Tools, SVG-based, accessible; capable but heavier than needed for this personal build. Generic ECharts/uPlot: fast time-series but you'd build candlesticks, panes, financial hit-testing yourself. | v5 specifics: one chart per container; series via `chart.addSeries(...)`; panes via the pane index; keep one time format per series and ascending unique times; use `update()` for the forming bar; use series/pane **primitives** for the forecast cone and drawing layers, custom series only if new data/scales are needed; markers via `createSeriesMarkers`; axes/coordinates via public conversion APIs, never DOM pixels. Call `chart.remove()` on teardown; create once per mount. |
| Realtime transport | Browser-native **WebSocket**; Node **`ws`** attached through **`@fastify/websocket`** | Socket.IO only if you need rooms/reconnects built in and accept the extra protocol overhead | One server process in personal mode; JSON frames first with Zod validation. |
| Server framework | **Fastify + TypeScript + Zod** | Express (simpler but slower, fewer built-ins); Hono (nice but WS story differs) | Serves `/api/v1`, `/ws`, and built web assets. Pino logging is built in. |
| Ingestion / scheduling | Provider adapter + in-process event bus + timers for bar-boundary jobs; DB-backed jobs table for backfills/outcome grading | BullMQ + Redis if you split worker processes or want durable queues | No Redis requirement in the single-process personal build. |
| Database | **PostgreSQL 16+** in Docker, with **Drizzle ORM** or Kysely and SQL migrations | SQLite if you truly want zero services (but fewer concurrency/type options); TimescaleDB extension optional for large tick/bar history | System of record for bars, forecasts, drawings, paper ledger, layouts. |
| Cache / pub-sub | In-process memory cache + event emitter | Redis 7+ only when splitting API/realtime/worker processes | Avoid operating Redis for one user unless there's a measured need. |
| ML service | **Python 3.12+, FastAPI, pandas/Polars, NumPy, scikit-learn, LightGBM**, model artifacts via joblib/ONNX, managed with `uv` or pip-tools | Keep a TypeScript baseline (`baseline_drift_vol`) in the server as the always-on fallback; run `services/ml` as a sidecar | Training is a CLI job; inference is `POST /predict`. The server must degrade to baseline if the ML service is down. |
| Testing / quality | **Vitest** (unit/integration), **Playwright** (+ axe) for E2E, **pytest** for ML, ESLint + Prettier, TypeScript `--noEmit` | fast-check for property tests (aggregation/ledger) | CI runs lint → typecheck → unit/integration → build → E2E. |
| Local orchestration | **Docker Compose**: `postgres`, `server`, `ml`, `web` (or run web with `pnpm dev`) | One `pnpm dev` command for web/server + Docker for Postgres is a good inner loop | Demo Mode works without any vendor key. |
| Observability | Pino structured logs, `/healthz`, `/readyz`, lightweight metrics page/log summary | Prometheus/Grafana optional | Personal scale doesn't need a full observability stack. |

### 5.3 Repository layout

```
apps/
  web/                 Vite + React + TypeScript SPA
  server/              Fastify server: REST, WS gateway, ingestion, aggregation,
                       indicator snapshots, forecast scheduler, paper ledger
services/
  ml/                  Python FastAPI training + inference sidecar
packages/
  contracts/           Zod schemas, shared TS types, WS protocol
  indicators/          Pure incremental + batch indicator library
  chart/               ChartAdapter, overlays, drawing geometry, coordinate transforms
  config/              Shared lint/TS/Vitest config
infra/
  docker-compose.yml
  migrations/
docs/
  adr/                 Architecture decision records
  model-cards/         Generated model cards and evaluation reports
```

Inside `apps/server`, keep clear modules (`marketdata/`, `aggregation/`, `indicators/`, `forecasts/`, `replay/`, `paper/`, `http/`, `ws/`) even though they run in one process. If a later need forces splitting them into separate services, those module seams are the cut lines.

**Configuration (`.env.example`, no real secrets committed):** `HOST=127.0.0.1` (bind localhost by default), `PORT`, `MARKET_DATA_PROVIDER` (`demo` default), `MARKET_DATA_API_KEY`/`MARKET_DATA_API_SECRET` (provider-specific names documented in the adapter README), `DATABASE_URL`, `ML_SERVICE_URL`, `FORECAST_ENABLED=true`, `FORECAST_INTRABAR_ENABLED=false`, `PAPER_STARTING_BALANCE=10000`, `DEFAULT_INSTRUMENT=us_equity:SPY`, `DEFAULT_WATCHLIST=us_equity:SPY,us_equity:QQQ,crypto_spot:BTC-USD`, `DEMO_SEED`, `APP_TIMEZONE=America/New_York`, `REDIS_URL` (optional; unused in personal mode), feature flags. Vendor keys are server-only.

---

## 6. Domain model and data contracts

All transport timestamps are **integer epoch milliseconds in UTC**. A bar's timestamp `t` is its **open time**; it closes at `t + intervalMs`. The UI displays exchange-local time and labels it (e.g., `ET`). Define these in `packages/contracts` with Zod schemas and derive TypeScript types from them.

```ts
type AssetClass = "us_equity" | "crypto_spot";
type Interval = "1m" | "5m" | "15m" | "1h" | "1d";
type Session = "regular" | "extended" | "all";
type DataFreshness = "live" | "delayed" | "eod" | "demo";

interface Instrument {
  id: string;                 // canonical: "us_equity:SPY", "crypto_spot:BTC-USD"
  symbol: string;             // display symbol: "SPY", "BTC-USD"
  name: string;               // "SPDR S&P 500 ETF Trust"
  assetClass: AssetClass;
  exchange: string;           // "NYSE Arca", "Coinbase"
  currency: string;           // "USD"
  timezone: string;           // IANA, e.g. "America/New_York"
  tickSize: number;           // display precision derived from this
  tradable: boolean;
}

interface Bar {
  instrumentId: string;
  interval: Interval;
  t: number;                  // open time, UTC ms
  o: number; h: number; l: number; c: number; v: number;
  session: Session;
  isClosed: boolean;
  seq?: number;               // provider/gateway ordering when available
}

interface Quote {
  instrumentId: string;
  ts: number;                 // provider event time, UTC ms
  receivedAt: number;         // server receive time
  last: number;
  bid?: number; ask?: number; bidSize?: number; askSize?: number;
  open: number; high: number; low: number; prevClose: number;
  volume: number;
  change: number; changePct: number;   // vs prevClose
  freshness: DataFreshness;
  marketStatus: "pre" | "open" | "post" | "closed" | "unknown";
}

interface IndicatorValue {
  key: string;                // stable id incl. params, e.g. "rsi:14"
  values: Record<string, (number | null)[]>; // aligned to bars; null during warm-up
  state?: "bullish" | "bearish" | "neutral" | "overbought" | "oversold" | "warming_up";
  asOf: number;               // close time of last included bar
  includesFormingBar: boolean;
}

interface Forecast {
  id: string;
  instrumentId: string;
  interval: "1m" | "5m";
  asOf: number;               // close time of the last finalized bar used
  horizonMinutes: 5 | 15 | 30 | 60;
  modelKey: string;           // "baseline_drift_vol" | "gbm_v1" | ...
  modelVersion: string;       // immutable artifact version, e.g. "gbm_v1.3.0+2026-11-30"
  status: "ok" | "abstain" | "insufficient_data";
  reason?: string;            // enum-like reason when not ok
  anchorPrice: number | null; // close of the anchor bar when status === "ok"
  directionProbUp: number | null;      // 0..1: P(return over horizon > 0)
  expectedReturnBps: number | null;    // model-estimated mean simple return, bps
  quantiles: { p10: number; p50: number; p90: number } | null; // simple returns, 0.001 = +0.10%
  isIntrabar: boolean;        // true only for opt-in preliminary 1 Hz refresh
  trainingCutoff: number | null;       // latest data timestamp used to train the model
  sampleSize: number | null;           // out-of-sample evaluation window size for the card
}
```

Additional contracts:

- **Forecast outcome:** `{ forecastId, realizedReturn, directionCorrect, insideP10P90, scoredAt }`, written once when `asOf + horizonMinutes` is complete and the bar is finalized.
- **Recap event:** `{ id, instrumentId, sessionDate, ts, kind, ruleId, ruleText, directionHint?, relatedForecastId?, price }` with fixed rule definitions stored in config.
- **Drawing:** `{ id, userId, instrumentId, kind, points: [{time, price}], style, locked, visible, zIndex, createdAt, updatedAt }`. Points use chart time + price, never raw pixels. `kind` ∈ trendline, horizontal, ray, rectangle, channel, fib, text, measure.
- **Paper account:** `{ id, userId, mode: "live_paper" | "replay_paper", startingBalance, cash, realizedPnl, createdAt, resetAt? }`.
- **Paper order/fill:** market orders only in v1; long-only spot; fractional quantities allowed for crypto, whole shares for equities unless the user explicitly configures fractional equities.

**Time and price conventions**

- Store and transmit UTC. Convert to exchange timezone only at render time. Use a timezone library, not manual offsets.
- Do not shift bar timestamps to local time in storage. Daily bars are anchored to the exchange session date.
- Intraday bars are unadjusted for splits/dividends. Document how corporate actions are handled; do not silently mix adjusted and unadjusted series in a single chart.
- Validate `low <= min(open, close) <= max(open, close) <= high` and non-negative volume before emitting any bar.

---

## 7. Live market data, realtime pipeline, and WebSocket behavior

### 7.1 Live price update tools (provider candidates)

The browser must never connect directly to a market-data vendor. Vendor credentials stay in the server. The server connects to the vendor's real-time WebSocket (and REST for history/backfill), normalizes events, and fans them out to the browser over one local WebSocket. That keeps keys private, ensures the quote header, forming candle, indicators, forecasts, and paper fills all read the same tape, and makes switching providers an adapter change rather than an app rewrite.

**Provider comparison for a personal, active-trading setup** (list prices and entitlements checked **2026-12-26**; vendors change plans often — verify at signup):

| Tool | Best for | Live transport and entitlement | Indicative price | Watch-outs |
|---|---|---|---|---|
| **Alpaca Market Data** | Lowest-friction consolidated real-time US stocks/ETFs for one active trader | REST + WebSocket. Basic (free): real-time **IEX only**, 30 WebSocket symbols, 200 REST calls/min, latest 15 min restricted/delayed SIP, 7+ years history. **Algo Trader Plus ($99/mo)**: real-time coverage of **all US stock exchanges**, unlimited WebSocket symbols, 10,000 REST calls/min, no 15-min restriction. | **$0 Basic; $99/mo Algo Trader Plus** | Free IEX-only is a single venue, not full consolidated NBBO — fine for prototyping and maybe liquid ETFs, not ideal for active execution decisions. **Default paid recommendation for active US equities.** Also offers crypto and paper-trading APIs, but our app's paper account is separate. |
| **Massive** (formerly Polygon.io) | Premium US tape + deep history + clean WebSocket/API from one vendor | Stocks WebSocket at `wss://socket.massive.com/stocks`; paid tiers add WebSockets, trades/quotes/snapshots, and real-time (exchange agreements must be signed in the dashboard). Per Massive's docs: Basic is REST-only; trades start at Developer, quotes at Advanced; **Stocks Advanced reaches real-time stocks over REST, WebSocket, and flat files**. | Individual Stocks plans, indicative: Basic $0, Starter ~$29/mo, Developer ~$79/mo, **Advanced ~$199/mo** (check the current plan table) | Crypto is a separate Currencies subscription; options are separate too. No extra cost for flat files on paid tiers. Best if you want full-tape depth/timestamps and are willing to pay ~2× Alpaca. |
| **Twelve Data** | One multi-asset API for personal use, with REST + WebSocket + indicators | Individual plans are licensed for **personal/internal use**. Basic: 8 API credits/min, 800/day, 8 trial WebSocket credits, no production display. Grow from $29/mo adds real-time US stocks; pre/post data only on Pro/Ultra; practical WebSocket capacity starts on Pro ($99/mo, 500 WS credits). | Basic $0; Grow from $29/mo; **Pro from $99/mo**; Ultra from $329/mo | WebSocket subscriptions consume credits per symbol; pre/post needs Pro+; Basic is development/evaluation only. Verify the plan table since tiers/credits change. |
| **Databento** | Power-user path for normalized market data, depth/order book, futures/options later, usage-based history | Real-time + historical API with normalized schemas; live plans are paid and historical is usage-based (third-party 2026 summaries cite $125 in trial credits and live plans from around $199/mo; the pricing page did not render fully during research — verify directly). | Usage-based; paid live plans | More setup than a two-symbol SPY/QQQ dashboard needs; a good upgrade path if you later want order-book depth or futures. |
| **Coinbase Advanced Trade public WebSocket** | Free real-time crypto (BTC-USD, ETH-USD, etc.) | Public market-data endpoint `wss://advanced-trade-ws.coinbase.com`; unauthenticated channels include `ticker`, `ticker_batch` (~5s batches), `candles`, `market_trades`, `level2`, `heartbeats`, `status`. Send a subscription within 5 seconds; one channel per subscribe message; subscribe to `heartbeats` alongside quiet channels. | Free public market data (exchange terms/limits apply) | Public feeds are best-effort, not an SLA. Kraken WebSocket v2 or another exchange is a valid alternative, especially outside the US. |
| **Built-in Demo provider** | Development, UI testing, and offline use | Deterministic seeded simulated trades/bars through the same adapter, aggregation, indicator, forecast, and WS code paths | $0 | Must always be labeled **Demo**. Never used as a silent fallback for a failed live feed. |

**Recommended path for this build:** implement the adapter interface and Demo provider first, then one real US-equity adapter. For most personal active traders, **Alpaca Algo Trader Plus ($99/mo)** is the best balance of consolidated real-time coverage, history, WebSocket symbol limits, and cost. Choose **Massive Stocks Advanced ($199/mo)** if you want the richer full-tape API, flat files, and are comfortable with the higher price. Choose **Twelve Data Pro** if one multi-asset API matters more than the deepest US equity feed. Use **Coinbase's public WebSocket** for crypto so crypto doesn't require a second paid equities plan. Do not rely on a free single-venue or 15-minute-delayed tier for active trading; the UI must label any such feed honestly.

*Sources checked 2026-12-26: [Alpaca Market Data](https://alpaca.markets/data) and [Alpaca Market Data API docs](https://docs.alpaca.markets/us/docs/about-market-data-api); [Massive pricing](https://massive.com/pricing) and [Massive subscription guide](https://massive.com/knowledge-base/article/what-are-the-different-massive-subscriptions-i-can-use); [Twelve Data individual pricing](https://twelvedata.com/pricing); [Databento pricing](https://databento.com/pricing) (search summary only; page did not fully render); [Coinbase Advanced Trade WebSocket guide](https://docs.cdp.coinbase.com/coinbase-app/advanced-trade-apis/guides/websocket). Library sources: [lightweight-charts](https://github.com/tradingview/lightweight-charts), [TradingView Advanced Charts](https://www.tradingview.com/advanced-charts/), [Highcharts Stock](https://www.highcharts.com/products/stock/). Re-verify prices, entitlements, and license terms before purchase.*

### 7.2 Provider abstraction

Create one `MarketDataProvider` interface with implementations for `demo`, `alpaca`, `massive` (or whichever licensed vendor is configured), `coinbase` (crypto public WS), and test doubles. Required capabilities: `searchInstruments`, `getInstrument`, `getTradingCalendar`, `getBars` (historical + replay range), `getSnapshot`, `subscribeTradesOrQuotes`, `subscribeBars` or trade-driven aggregation, and `getProviderStatus`. The adapter normalizes everything into the contracts above and tags each payload with `freshness`.

**Data rights are still a requirement for personal use.** Before enabling a live provider, record in `docs/adr/` what the vendor's personal-use license permits: personal display, non-display/derived use, historical replay, symbol limits, and whether options-chain history is included. Leave a feature disabled if the license does not cover it. Never bypass exchange entitlements. The Settings → Data & Licenses page lists the active provider, entitlement/delay level (e.g., "Alpaca · SIP/All exchanges · real-time" vs "Alpaca · IEX only"), and attribution text without exposing credentials.

### 7.3 Pipeline

```
Vendor WS/REST ──▶ Provider adapter ──▶ Normalizer + validator ──▶ Tick router (single owner per symbol in the server process)
                                                                       │
        ┌──────────────────┬─────────────────────┬─────────────────────┼────────────────────────┐
        ▼                  ▼                     ▼                     ▼                        ▼
  Quote cache       Bar aggregator        Indicator engine      Forecast scheduler       Persistence
  (in-process     1m → rollups to 5m,     incremental TS       at finalized bar close   bars, forecasts,
   map; Redis       15m, 1h, 1d          snapshot by symbol    → ML service / baseline  outcomes, events
   optional)                                                                            
        └──────────────────┴─────────────────────┴─────────────────────┴────────────────────────┘
                                             │
                              in-process event bus (Redis optional if split)
                                             │
                             Fastify WebSocket gateway ──▶ Browser (single active symbol)
```

- **Single owner per instrument.** In the personal single-process server, the tick router is the only owner of each instrument. If the server is ever split across processes, add a Redis lease so only one realtime instance aggregates and publishes a given instrument; gateways only fan out.
- **Aggregation.** Build 1m bars from the finest data the provider supplies, then roll up 5m, 15m, 1h, and 1d bars using exchange session rules. If a provider supplies finalized bars directly, reconcile them against aggregated bars and prefer the provider's finalized bar for closed intervals. Every bar is idempotent under duplicate or out-of-order events.
- **Late and duplicate data.** Maintain a short watermark (configurable, e.g., 500–2000 ms) per instrument. Drop duplicates by trade id or `(ts, price, size)`; buffer out-of-order events briefly. If a late trade changes a just-closed bar, persist the correction, recompute indicators idempotently, and publish a `bar_correction` message. Forecasts are generated only after the watermark passes bar close.
- **Gap recovery.** Detect sequence gaps and missing bars. Backfill via REST, finalize corrected bars, recompute affected indicator state, and publish corrections plus a `resync_required` message if the gap exceeds the gateway buffer (keep a bounded recent-message ring buffer in memory; Redis Streams optional). Never silently skip a gap or draw an invented flat bar.
- **Forecast scheduling.** After a bar is finalized and indicators are updated, enqueue exactly one forecast request per `(instrumentId, interval, horizonMinutes, asOf)` unless a forecast already exists. Store it, cache it, and publish a `forecast` message. Forecast generation runs off the tick path and never blocks ticks or chart updates.
- **Startup.** On boot, reload recent bars and rebuild indicator state from the last N bars (N ≥ maximum warm-up + 100). Service restart mid-session should quickly restore continuity.
- **Demo feed.** Deterministic seeded simulator that generates realistic trades/quotes during a virtual or wall-clock session, drives the same aggregation and forecast code paths, and can be replayed identically. Tests inject a fake clock. Demo prices are never labeled live.

### 7.4 WebSocket protocol (`/ws`, protocol `v1`)

Start with JSON frames (binary optimization later). Every client message carries `v`, `type`, and optional `id`. Every server message carries `v`, `type`, and `ts`. Use Zod discriminated unions in `packages/contracts`.

**Client → server**

```json
{ "v": 1, "type": "subscribe", "id": "req-1", "instrumentId": "us_equity:SPY", "interval": "1m", "channels": ["quote", "bars", "indicators", "forecast"] }
{ "v": 1, "type": "unsubscribe", "id": "req-2", "instrumentId": "us_equity:SPY" }
{ "v": 1, "type": "set_interval", "id": "req-3", "interval": "5m" }
{ "v": 1, "type": "set_watchlist", "id": "req-4", "instrumentIds": ["us_equity:SPY", "us_equity:QQQ", "crypto_spot:BTC-USD"] }
{ "v": 1, "type": "ping", "id": "req-5" }
```

**Server → client**

```json
{ "v": 1, "type": "hello", "ts": 1798300000000, "data": { "connectionId": "c_123", "serverTime": 1798300000000, "heartbeatMs": 10000, "protocol": 1 } }
{ "v": 1, "type": "subscribed", "id": "req-1", "data": { "instrumentId": "us_equity:SPY", "interval": "1m", "channels": ["quote", "bars", "indicators", "forecast"], "lastSeq": 88412 } }
{ "v": 1, "type": "quote", "seq": 88413, "ts": 1798300079500, "data": { "instrumentId": "us_equity:SPY", "last": 684.21, "changePct": 0.42, "freshness": "live" } }
{ "v": 1, "type": "bar_update", "seq": 88414, "ts": 1798300079700, "data": { "instrumentId": "us_equity:SPY", "interval": "1m", "bar": { "t": 1798300020000, "o": 684.10, "h": 684.30, "l": 684.02, "c": 684.21, "v": 12800, "isClosed": false } } }
{ "v": 1, "type": "bar_close", "seq": 88415, "ts": 1798300080250, "data": { "instrumentId": "us_equity:SPY", "interval": "1m", "bar": { "t": 1798300020000, "o": 684.10, "h": 684.30, "l": 684.02, "c": 684.21, "v": 13100, "isClosed": true } } }
{ "v": 1, "type": "indicators", "seq": 88416, "ts": 1798300080400, "data": { "instrumentId": "us_equity:SPY", "interval": "1m", "asOf": 1798300080000, "includesFormingBar": false, "values": { "rsi:14": { "rsi": 58.2 }, "ema:9": { "ema": 684.07 } } } }
{ "v": 1, "type": "forecast", "seq": 88417, "ts": 1798300080600, "data": { "instrumentId": "us_equity:SPY", "interval": "1m", "asOf": 1798300080000, "horizonMinutes": 5, "status": "ok", "modelKey": "gbm_v1", "modelVersion": "gbm_v1.3.0+2026-11-30", "anchorPrice": 684.21, "directionProbUp": 0.56, "expectedReturnBps": 10.0, "quantiles": { "p10": -0.0021, "p50": 0.0008, "p90": 0.0037 } } }
{ "v": 1, "type": "session", "ts": 1798300081000, "data": { "marketStatus": "open", "freshness": "live", "nextClose": 1798329600000 } }
{ "v": 1, "type": "bar_correction", "seq": 88418, "ts": 1798300083000, "data": { "instrumentId": "us_equity:SPY", "interval": "1m", "bar": { "t": 1798300020000, "c": 684.23, "v": 13200, "isClosed": true }, "reason": "late_trade" } }
{ "v": 1, "type": "heartbeat", "ts": 1798300090000 }
{ "v": 1, "type": "error", "ts": 1798300091000, "data": { "code": "SUBSCRIPTION_LIMIT", "message": "Active symbol limit reached", "retryable": false } }
```

Example payloads above are illustrative; omit undefined optional fields and generate types from Zod. Every symbol-scoped stream has a monotonically increasing `seq` per connection/instrument. Sequence gaps trigger a client resync ([§7.6](#76-client-connect-reconnect-and-staleness-behavior)).

### 7.5 Subscription rules

- **Focus Mode:** each connection has at most **one active real-time symbol subscription** for full quote/bar/indicator/forecast data. Subscribing to a new symbol atomically replaces the old one; no lingering subscriptions or timers for the previous symbol.
- **Interval switches** happen on the same subscription (`set_interval`) and return an indicator snapshot plus latest forecast for the new interval. Historical bars for the new interval come from REST; live updates are buffered until the merge is ready.
- **Watchlist:** separately multiplexed, throttled to at most one quote update every 1–2 seconds per instrument and batched into a single `watchlist_quotes` message. Watchlist rows never receive bar/indicator/forecast channels. Server enforces a limit (default 50 instruments).
- **Multi-Chart Mode (Phase 6):** at most four simultaneous symbols per connection. The focused pane has full realtime channels; the other panes receive throttled quotes and bar updates at most once per second. Only one pane's forecast is streamed at full cadence; others refresh on focus.
- **Server limits:** validate instrument IDs, channel allowlists, frame size, and message rate per connection; close misbehaving consumers with a clear error code. Limits protect the local server from accidental client loops, not hostile multi-tenant traffic.

### 7.6 Client connect, reconnect, and staleness behavior

1. Open WS; wait for `hello`. If no `hello` within 5 seconds, retry with jittered exponential backoff (0.5s → 15s cap).
2. Send `subscribe`; when `subscribed` arrives, buffer incoming live frames while fetching REST bars (e.g., last 1,000 bars or enough to cover default view plus warm-up) and latest forecast snapshot.
3. Merge REST bars with buffered live frames by open time; closed bars replace, forming bars merge; older frames for already-covered intervals are dropped. Then render and continue streaming.
4. On disconnect: show `Reconnecting` in the status strip, dim live data, keep the chart visible, and retry. On reconnect, resubscribe, fetch bars from `lastConfirmedBarOpenTime - 2 × interval` to now, fetch the latest forecast, replace/merge, and resume. If the gateway supports replay from `lastSeq`, prefer replaying missed frames and still reconcile with REST.
5. If a `seq` gap is detected and incremental recovery fails, perform a full REST resync for the active symbol and show a brief "Resynced" notice.
6. **Stale** is decided server-side from provider heartbeats and the instrument's liquidity profile (not guessed in the browser). If the server has not confirmed fresh data within its threshold, it sends `session` with a stale quality flag and the UI shows a `STALE` badge; forecasts are dimmed/labeled with their last update time. If the WebSocket is silent for 15 seconds (two missed heartbeats), the client treats the connection as lost.
7. No silent fallbacks. An entitlement error, expired vendor credential, or closed provider feed produces an explicit banner with the provider's user-safe message and a retry action when appropriate. Never quietly swap in delayed/demo data.

### 7.7 Market closed, pre-market, after-hours, and crypto behavior

Session behavior is a first-class state machine, not an afterthought. For US equities/ETFs, use the exchange calendar in `America/New_York` (DST-aware): pre-market typically 4:00–9:30 ET, regular session 9:30–16:00 ET, after-hours typically 16:00–20:00 ET, early-close days at 13:00 ET, plus weekends and exchange holidays. Extended-hours access depends on the provider entitlement. Crypto spot pairs trade continuously 24/7 with UTC-day sessions. Do not hardcode a single timezone offset or ignore early closes; load/maintain the calendar and test it.

| Area | When a US equity/ETF market is closed | Crypto (24/7) |
|---|---|---|
| **Top bar / status** | Gray `CLOSED` pill, `last update 16:00 ET`, next-open countdown (`opens in 2h 14m` or `opens Mon 09:30 ET`). `LIVE` chip is hidden. WebSocket heartbeat continues or reconnects automatically before the next session. | Normal `LIVE`/freshness status around the clock; session boundary is UTC day. |
| **Quote header** | Last regular-session print/close and change vs prior close, rendered muted; as-of timestamp fixed; no tick flash. With licensed extended-hours data and `Extended` enabled, show `PRE`/`AH` prices and timestamp explicitly; otherwise do not fabricate them. | Live quote header and tick flashes continue. |
| **Chart** | Shows last session's bars; the final forming candle is finalized at the close with no new bar until the next open. 1m/5m/15m/1h/1d, zoom/pan, indicators, drawings, and replay remain fully usable. Daily bar for the session is finalized. On next open, new forming bar starts with the first trade. | Continuous bars; new UTC-day session starts at 00:00 UTC; no artificial close gap. |
| **Indicators** | Freeze on final values (labeled `final`). Session-anchored VWAP, Volume Profile, and Pivot Points stay tied to the completed session and reset at the next open. No live "forming bar" values outside a session. | Continue uninterrupted; session indicators reset at UTC day boundary (0:00 UTC by default). |
| **Forecasts** | No new equity forecasts while closed. Because horizons are blocked from crossing the regular close, no valid active forecast remains at 16:00; the cone is hidden and the Forecast tab shows: "Market closed — forecasts resume after the open once the first 1m bar finalizes. Crypto forecasts continue 24/7." Do not keep showing an expired estimate as current. Paper/outcome grading of the final forecasts still completes. | Forecasts continue on finalized bars 24/7 (with abstain gates for liquidity/volatility). |
| **Ingestion / vendor socket** | The server may unsubscribe from or close vendor streams once the session is fully closed to save connection/credit limits, while keeping local WS clients connected via heartbeats. About 5 minutes before the next open, reconnect provider streams, prefetch warm-up bars, and rebuild state. If the provider streams pre-market, mark those bars `extended`/pre and do not feed equity forecasts. | Always subscribed. |
| **Watchlist** | Rows show dimmed last prices, `CLOSED` session badges, still sortable, no flashing. A mixed watchlist keeps crypto rows updating live while equity rows stay muted. | Continues live. |
| **Paper trading** | Equity/ETF market orders are rejected with `MARKET_CLOSED` (v1 paper is regular-session market orders only). Ticket shows the next open and disables submit. Replay paper is unaffected. | Allowed 24/7 with fresh crypto quotes. |
| **Alerts** | Price/indicator/forecast alerts evaluate only on fresh session data; they are not triggered by stale prints or after-hours ticks unless extended-hours alerts are explicitly enabled. Pending alerts carry over to the next session. | Continue normally. |
| **Replay** | Works at any time regardless of market hours; no live subscription or current-market dependency once the session data is loaded. | Works at any time. |
| **Close finalization** | After the close plus watermark, reconcile the closing bar against the provider's finalized/official close where available, persist corrections, mark the session closed, and finalize daily bars/outcome grading. An `EOD finalize` job (scheduled from the calendar) runs even if no browser is open. If the provider drops during market hours, show `STALE`, not `CLOSED`; only the calendar + confirmed session state may declare closed. | No close finalization; roll daily bars at 00:00 UTC. |
| **Next open** | Pre-open warm-up rebuilds rolling indicators, cancels stale snapshots, and starts forecasts only after the first finalized 1m bar (models need valid features). Chart jumps to the new session when live and not scrolled back; if the owner has panned into history, show a "New session started — jump to live" affordance. | Not applicable. |

---

## 8. Experience specification

### 8.1 Layout (desktop-first, ≥1280px)

```
┌──────────────────────────────────────────────────────────────────────────────────┐
│ LIVE TRADER   [SPY ▾]   Search symbols… (⌘K)      OPEN · LIVE   ● Connected  [Replay] │
├───────────────┬──────────────────────────────────────────────┬───────────────────┤
│ WATCHLIST     │  SPY  SPDR S&P 500 ETF    684.21  +0.42% ▲   │ Forecast          │
│ ▸ SPY  684.21 │  [1m] [5m] [15m] [1h] [1d]   Indicators  Draw │ Technicals        │
│   QQQ  612.08 │                                              │ Paper             │
│   BTC-USD …   │                                              │                   │
│  + Add symbol │            CANDLESTICK CHART                 │  (tab content)    │
│               │     volume pane · VWAP · Bollinger · cone    │                   │
│               │                                              │                   │
├───────────────┴──────────────────────────────────────────────┴───────────────────┤
│ 10:31:02 ET · O 684.10  H 684.30  L 684.02  C 684.21 · Vol 12.8K · 1m forming    │
└──────────────────────────────────────────────────────────────────────────────────┘
```

- **Top bar (52–56px):** working-title mark, symbol switcher, global search (`⌘K` / `Ctrl+K`), market-status pill, data-freshness pill, connection pill, mode badge, Replay/Go Live button, settings. Clicking the symbol opens the same command palette as search.
- **Left watchlist (collapsible, 240–280px):** saved instruments with symbol, last price, % change vs prior close, gap % (near the open), relative volume when available, direction glyph, tiny sparkline (optional), and data-quality/session badge (`PRE`, `RTH`, `AH`, `CLOSED`, `24/7`). Clicking or pressing `[`/`]` switches the focused symbol immediately. Selected row has clear focus styling. Sort menu: Manual, % Change, Relative Volume. Add/remove/reorder persisted locally. Empty state invites adding `SPY`, `QQQ`, and `BTC-USD`.
- **Central chart workspace (fluid, largest area):** quote header sits directly above the chart, not in the right rail. It shows symbol, name, exchange/asset class, last price, absolute and percent change, bid/ask/spread when available, day O/H/L/C, volume, VWAP, ATR%, session badge, and as-of time. Price and change colors flash briefly on tick only when direction changes meaningfully; respect `prefers-reduced-motion`.
- **Right insight rail (collapsible, 340–380px):** tabs **Forecast**, **Technicals**, **Paper** (plus an **Alerts** bell in the top bar). In Replay mode, tabs become **Recap**, **Technicals**, **What-if**, **Paper**. The rail is scrollable independently; it never pushes the chart's height around as content updates. Cap visible updates to ~4 Hz so numbers are readable.
- **Bottom status strip (32px):** crosshair OHLC/volume/time, active interval and whether the candle is forming or closed, last update age, keyboard hints in Replay, and a non-removable microdisclaimer link ("Simulated / educational. Not investment advice.").

At 1024–1279px: watchlist collapses to an icon rail, right rail becomes a toggleable drawer. Below 1024px: show a focused read-only chart with quote header and a notice that full tooling is designed for desktop; do not attempt a cramped full terminal.

### 8.2 Symbol search and focus switching

- `⌘K`/`Ctrl+K` opens an accessible command palette. Searches local watchlist immediately and debounced provider search (200ms) for equities/ETFs/crypto. Results show symbol, name, asset class badge, exchange, and current price if cheaply available.
- `Enter` on the highlighted result switches the focused symbol and closes the palette. Invalid/unknown symbols show suggestions ("No match for `APPL`. Did you mean `AAPL`?").
- Switching symbols: cancel/ignore in-flight responses for the previous symbol using request generation IDs, atomically swap subscription, show a skeleton for bars while keeping the shell stable, and clear symbol-scoped state (chart series, drawings, indicators, forecasts, paper ticket selection). Any stale response from the old symbol must never paint into the new one.

### 8.3 Chart requirements

- **Series:** candlesticks by default (hollow or filled up candles, filled down candles), volume histogram (green/red by candle direction with configurable up/down colors), optional line/area chart toggle. Use tabular numerals for all prices and axis labels.
- **Timeframes:** 1m, 5m, 15m, 1h, 1d segmented control. Default 1m. Preserve user's last-used interval per symbol in local storage; the URL should encode instrument, interval, and mode so views are linkable.
- **Navigation:** mouse-wheel/pinch zoom, drag pan, double-click reset to latest, "Go to latest" button when scrolled back, crosshair with OHLC readout, price/date axes. Support logarithmic scale toggle for price. Right margin leaves room for the latest price line/tag.
- **Session and time handling:** shade extended-hours regions when enabled; mark session boundaries subtly; show exchange time on the time axis. For crypto, use continuous UTC-day sessions and label timezone clearly. Handle DST and half-days through the exchange calendar, not hard-coded hours.
- **Live behavior:** the forming candle updates at animation-frame cadence from the latest quote/bar state; on `bar_close`, the candle is finalized and a new forming candle begins with the next tick. Show a subtle "forming" marker near the latest bar; make it clear when scrolled into history that live updates are still arriving off-screen.
- **Indicator panes:** overlays render in the price pane; oscillators render in up to three stacked panes under the main chart. Panes share the time axis and crosshair. Each pane has a label with indicator name/params and a remove/menu affordance on hover. Collapsing the volume pane is allowed; default shows volume.
- **Forecast cone:** when the "Show forecast" toggle is on and a valid forecast exists for the active interval, draw a translucent cone from the anchor close across the horizon: a shaded p10–p90 band, a median path, and a marker at the median endpoint, with horizon label. A tooltip states model, probability, range, and "as of" time. Cone colors must be distinguishable from up/down candles and accessible in both themes. If status is not `ok`, draw nothing and leave the explanation to the rail.
- **Overlays and drawings:** drawings sit above candles but below the crosshair; selection shows handles and a compact floating toolbar. All drawing hit-testing happens in chart coordinates, not raw pixels.
- **Performance:** for 10,000 historical bars, initial paint should not block typing; pan/zoom targets 60fps on a typical laptop; use incremental updates for the forming candle. Do not recreate the chart on each tick.

### 8.4 Forecast tab (projection UI) and text output

Header: **Forecast** with a small flask icon and "Experimental" chip. Subtitle: "Model estimates from finalized bars. Not a recommendation."

**Projection card wireframe (example copy for a 1m SPY chart; not to scale):**

```
┌─ Forecast ──────────────────────────────── Experimental ─┐
│ Model estimates from finalized bars. Not a recommendation.│
│                                                           │
│ 5 MIN                           updates at 10:32:00 ET    │
│                                        in 0:42            │
│   56% ↑   P(close above 684.21 in 5 min)                  │
│   [────────────────●──────────────]  50% mark             │
│   Median +0.08% (+$0.55) · Mean +0.10%                    │
│   80% range  −0.21% … +0.37%                              │
│   Price path 684.21 → 682.77 … 686.74                     │
│   gbm_v1.3.0 · as of 10:31:00 ET · next bar close 10:32   │
│   [Why this estimate?]  [Track record & model card]       │
│                                                           │
│ 15 MIN  58% ↑  Median +0.11%  80% range −0.34% … +0.55%  │
│ 30 MIN  51% ↑  Median +0.04%  80% range −0.62% … +0.71%  │
│                                                           │
│ READ · computed from the numbers above        [copy]      │
│ "Modest upward tilt over 5–15m. Price is above session    │
│ VWAP and EMA 9; RSI 58 is neutral; ATR is 0.34% of price. │
│ The 5m 80% range is −0.21% to +0.37%; the 30m signal is   │
│ near a coin flip. Next update at 10:32 ET. Not advice."   │
│                                                           │
│ [✓] Show forecast on chart        Track record & model card│
│ Probabilistic estimate for education/research. Markets are │
│ uncertain; forecasts can be wrong. Not investment advice.  │
└───────────────────────────────────────────────────────────┘
```

**Card requirements**

- Each configured horizon (1m chart: 5m, 15m, 30m; 5m chart: 15m, 30m, 60m) renders as a compact card; on smaller rail heights show the nearest horizon expanded and the rest as one-line rows that expand on click. Never hide the uncertainty range behind a tooltip.
- Horizon label and a subtle countdown to the next update (`updates at 10:32:00 ET · in 0:42` or `at bar close`). After the bar finalizes, show a brief "Updating…" shimmer and then the new forecast; if it fails, keep the previous card dimmed with "Last updated 10:31:00 ET · update delayed" rather than blanking the rail.
- **Direction:** `56% ↑` with a horizontal bar split at 50% and the explicit statement `P(close above 684.21 in 5 min)`. Near-coin-flip probabilities use neutral/blue tones; avoid bright green/red that imply certainty. Show the probability numerically and with a label ("modest upward tilt" per §10.7 wording rules), not color alone.
- **Moves:** show **median** return and price move (`+0.08%`, `+$0.55`), optionally mean (`expectedReturnBps`) in the "Why" popover, and the 80% interval both in % and in price (`682.77 … 686.74`). Label clearly which number is median vs mean so they are never conflated.
- **Model line:** model key/version, as-of time, training cutoff, and a **Why this estimate?** popover with top feature contributions if the model supports them, or a plain explanation for the baseline ("trailing 5-minute return distribution; no ML"). Never invent feature attributions.
- **Abstain/insufficient states:** replace numbers with a clear message and machine reason, e.g., "No estimate: unusually low liquidity (`abstain: liquidity`)"; "Insufficient history — needs 240 more bars (`insufficient_data`)"; "Market closed — forecasts resume after the open"; "No estimate: horizon crosses the close"; "Data stale since 10:31:12 ET". No placeholder numbers, no cone.
- **Scorecard link:** "Track record & model card" opens a modal with out-of-sample metrics, baseline comparison, evaluation window, sample size, calibration plot, 80% interval coverage, and last update. If the candidate model has not beaten the baseline on Brier score and pinball loss, the UI serves the baseline and states that plainly.
- **Show forecast on chart:** toggle controls the cone overlay (§8.3, §10.6). Default on.
- **No distracting motion:** a gentle highlight on new forecast arrival is enough; no slot-machine number rolling, especially when the owner is trying to read quickly.

**Text output (required in v1):** The **READ** block is a deterministic narrative generated from the same data as the cards and technicals — no LLM required. It updates on each new forecast/indicator snapshot (never more than once per second), has a copy button that copies plain text plus as-of timestamps and "Not investment advice", and is wired to an `aria-live="polite"` region that announces at most once per bar close. Its exact generation rules, bias vocabulary, and abstain examples are in [§10.7](#107-text-output-in-the-ui-deterministic-read-narrative-and-optional-grounding). Rule-triggered study events, what-if summaries, and alert messages are also text outputs; they follow the same "computed, timestamped, not advice" standard.

### 8.5 Technicals tab

- **Summary strip:** three to five computed one-line reads with explicit evidence, e.g. "Trend: above rising SMA 20 and 50; ADX 28 (developing trend)" / "Momentum: RSI 58 (neutral), MACD histogram positive" / "Volatility: ATR 0.34% of price; Bollinger width expanding". Generate these from deterministic rules on computed values; never use an LLM for this in v1. Each line is attributable to indicator values.
- **Indicator list:** every active indicator with its current value(s), state chip, warm-up progress, and quick actions (settings, hide, remove). Show "forming bar" vs "closed bar" basis and as-of time; users can toggle "Include forming bar" for the rail (default on for live values, while forecasts remain closed-bar).
- **Add indicator:** searchable grouped menu (Overlays / Oscillators), parameter form with validation (positive integers, valid periods, sensible bounds), color/style controls, preview only on valid input. Presets: "Trend", "Momentum", "Volatility", "Minimal" (SMA 20/50, VWAP, RSI, MACD, Volume).
- **Rules/conditions:** the panel can list transparent "Conditions met" (e.g., `RSI(14) < 30`, `Close crossed above VWAP`, `MACD line crossed above signal`) tied to rule IDs and rule descriptions. Never label these "Buy"/"Sell" or "Strong Buy". User can enable/disable condition tags.

### 8.6 Drawing tools

- Toolbar above/left of the chart: cursor, trendline, horizontal line, ray, rectangle, parallel channel, Fibonacci retracement, text note, measure, undo, redo, delete, clear all (with confirmation), lock/hide all.
- Creation: click-drag or click-point sequences as appropriate; show live preview. Fibonacci levels default `0, 0.236, 0.382, 0.5, 0.618, 0.786, 1` with labels; allow direction reversal. Measure tool shows Δprice, Δ%, bars, and elapsed time between anchors.
- Editing: select by click; drag anchors; keyboard nudging; style popover (color, width, dash, fill opacity, text); delete key; undo/redo for the last 50 actions. Respect lock state.
- Persistence: save debounced (500ms) via API; optimistic UI with rollback + toast on failure. Drawings are scoped to the local owner + instrument, mapped by timestamp/price so they survive reload, zoom, and timeframe switches. Reload restores exact logical positions. Touch/trackpad and keyboard-only deletion/nudging must work.
- If the chart library's built-in drawing tools are used, ensure they still satisfy persistence in our model and portability across timeframes; otherwise build the overlay ourselves.

### 8.7 Replay interface

When entering Replay, the top bar switches mode, the chart stops live updates, a replay control bar appears above or below the chart with Play/Pause, Step Back, Step Forward, speed selector (`1×, 2×, 5×, 15×, 30×`), a session scrubber, current replay time (exchange timezone), "Restart", and "Exit Replay". The right rail defaults to **Recap**. See §11 for behavior.

### 8.8 Visual system

- Dark theme by default; optional light theme in Phase 6 if tokens make it cheap. Financial-terminal precision, not neon clutter: layered neutral surfaces, subtle 1px borders, restrained accent color, high-quality typography.
- Suggested dark tokens (adjust for AA contrast in implementation): background `#0B0F14`, surface `#111821`, raised surface `#17212C`, border `#223041`, text `#E6EDF3`, muted text `#8FA0B3`, accent `#4C8DFF`, up `#1FCB8A`, down `#F0525B`, warning `#F5A524`, info `#4CC3FF`. Up/down must always be accompanied by `+`/`−` signs and ▲/▼ glyphs; provide a color-vision-deficiency mode using blue/orange.
- Typography: Inter (or system UI equivalent) for text; tabular numerals for prices; JetBrains Mono / ui-monospace for times, axis ticks, and quotes where alignment matters. Minimum body text 13px; core labels 14px; quote price 28–32px. Avoid all-caps for sentences.
- Spacing on a 4px grid; panels 8/12/16px padding. Cards use subtle borders rather than heavy shadows. Motion is functional (150–200ms), never bouncy on financial data. Between candles, present data; no confetti, rockets, or "to the moon" language.
- Logo/branding is a simple placeholder; do not imitate TradingView's marks or trade dress.

### 8.9 Accessibility and keyboard

- WCAG 2.2 AA target for contrast, focus, and controls. Full keyboard operation for search, mode switching, replay, drawing basic actions, tab panels, and order ticket. Visible focus rings.
- Shortcuts: `⌘K`/`Ctrl+K` search; `[` / `]` (or `Alt+↑/↓`) previous/next watchlist symbol; `1–5` switch timeframes when chart is focused; `G` jump to latest bar; `R` enter replay; `Space` play/pause in replay; `←/→` step bar in replay when paused; `F` toggle forecast cone; `A` open/close Alerts; `Esc` close modal/palette. Never hijack typing in inputs, and never bind order submission to a bare single key. Provide a shortcuts help modal.
- Screen readers: announce mode changes, errors, and bar-close summaries (throttled), not every tick. Chart has an accessible text summary region (latest quote, trend of last N bars, active indicators, and the Forecast READ block); drawing tools have labels and keyboard alternatives. Respect `prefers-reduced-motion` for flash/flash-like effects.

### 8.10 Alerts and the active-trader loop

- **Alerts drawer:** bell in the top bar with unread count; list of active and triggered alerts, each with rule text, instrument, created time, triggered time, trigger price/context, status (active/paused/triggered/expired), and delete/pause. Create from the top bar or by right-clicking a chart price/level: "Alert me when SPY crosses 685.00", "% change ≥ 1%", "VWAP cross", "RSI(14) > 70", "MACD bull cross", "5m forecast P(up) ≥ 0.60", "volume ≥ 2× 20-bar average". One-shot by default; optional repeat with cooldown (e.g., once per bar).
- **Server-side evaluation:** alerts live in Postgres and are evaluated by the server's alert module on each relevant finalized bar / fresh quote / new forecast. They survive browser reloads and closed tabs. Delivery while the app is open: in-app toast + alert center + optional browser Notification (requires user gesture/permission; when permission is not granted, the alert still fires in-app and shows in the log). No email/SMS/push service in v1.
- **No lookahead/no stale triggers:** evaluate on fresh data only; label the bar/quote/forecast that triggered it; replay mode never fires live alerts. A cooldown key `(alertId, triggerBucket)` prevents duplicate firing on ticks or replays. Forecast alerts require `status = ok`.
- **Connection loss behavior:** while the server is down, no triggers are evaluated; on recovery, do not fire missed historical crossings as if they happened now unless the rule is a state condition (e.g., "RSI is currently above 70") — for crossing alerts, mark "missed during disconnect" with the crossing time if it can be reconstructed from finalized bars, or skip and log. Be explicit in the alert context.
- **Active loop test:** from a cold load, the owner can search a symbol, switch timeframes, add an alert, switch to another watchlist symbol, and return without losing chart state or alert configuration. The focused chart stays anchored at the latest bars (or honors the owner's scroll position) across ticks; a "Jump to live" control appears when panned into history.

---

## 9. Technical indicator library (24 indicators)

Implement in `packages/indicators` as pure TypeScript with **two APIs** — batch (`compute(bars, params)`) and incremental (`createState(params)` with `update(closedBar, formingBar?)` / `snapshot()`) — sharing the same math so live, replay, and charts agree. No DOM, network, or clock dependencies.

**Rules**

- Use **closed bars** for definitive indicator state. Live forming-bar values are allowed for display and must be tagged `includesFormingBar: true`; they are provisional until the bar closes. Once a bar closes, its indicator values are immutable except for a published late-data correction.
- Warm-up returns `null`; the UI shows `—` and, when useful, "needs N more bars". Never seed with zeros to hide warm-up.
- Use Wilder's smoothing for RSI, ATR, ADX, and related directional measures; standard EMA/SMA definitions elsewhere. Document seed conventions in code and tests.
- Session-aware indicators (VWAP, volume profile, pivot points) reset at the exchange session boundary in the exchange timezone, or run 24/7 on UTC days for crypto.
- Each indicator declares an output schema, default params, pane type (overlay or oscillator), value formatting (price, %, ratio), and state rules.
- Golden tests against trusted reference values (hand-computed or established library fixtures) with documented tolerance (e.g., 1e-6 relative for price overlays, 1e-4 for oscillators), plus edge cases: warm-up, flat prices, zero volume, all-down bars, split-like gaps in test fixtures.

**Default indicator setup for an active intraday trader**

On first run, show the "Intraday Active" layout: candlesticks + Volume pane, with **VWAP**, **EMA 9**, **EMA 21**, and **Bollinger Bands (20, 2)** overlays, plus **RSI(14)** and **MACD(12,26,9)** panes. Keep the full library one click away. The **Technicals** tab summarizes trend (price vs VWAP/EMA/SMA, ADX, SuperTrend), momentum (RSI, MACD histogram, Stochastic), volatility (ATR%, Bollinger bandwidth), and volume (relative volume, OBV slope) using only active/computed values. Presets: **Intraday Active** (above), **Trend**, **Momentum**, **Volatility**, **Minimal** (SMA 20/50, VWAP, RSI, MACD, Volume), and **Clean** (candles + volume only).

| # | Indicator | Pane | Default params | Key outputs / levels |
|---|---|---|---|---|
| 1 | Simple Moving Average (SMA) | Overlay | close, 20 (presets 50, 200) | line; multi-instance |
| 2 | Exponential Moving Average (EMA) | Overlay | close, 9 (presets 21, 50) | line; multi-instance |
| 3 | VWAP | Overlay | session-anchored, optional bands (1σ, 2σ) | VWAP line + optional bands |
| 4 | Bollinger Bands | Overlay | length 20, mult 2.0 | middle/upper/lower, %B, bandwidth |
| 5 | Keltner Channels | Overlay | EMA 20, ATR 10, mult 2 | middle/upper/lower |
| 6 | Donchian Channels | Overlay | length 20 | upper/middle/lower |
| 7 | Ichimoku Cloud | Overlay | 9, 26, 52, 26 | tenkan, kijun, senkou A/B, chikou (displaced; no future leakage in signals) |
| 8 | Parabolic SAR | Overlay | step 0.02, max 0.2 | dots |
| 9 | SuperTrend | Overlay | ATR 10, mult 3 | line + direction |
| 10 | Volume Profile | Overlay (histogram at right) | session, 24 rows, 70% value area | POC, VAH, VAL, histogram |
| 11 | Pivot Points (Classic) | Overlay | prior session/day; classic formula | P, R1–R3, S1–S3 |
| 12 | Volume | Pane | none | histogram colored by candle; volume MA optional |
| 13 | Relative Strength Index (RSI) | Pane | 14 | line; levels 30/70 |
| 14 | MACD | Pane | 12, 26, 9 | MACD line, signal, histogram |
| 15 | Stochastic Oscillator | Pane | 14, 3, 3 | %K, %D; levels 20/80 |
| 16 | Average True Range (ATR) | Pane | 14 | ATR value and ATR% of close |
| 17 | ADX | Pane | 14 | ADX, +DI, −DI; level 25 |
| 18 | On-Balance Volume (OBV) | Pane | none | line, optional EMA |
| 19 | Money Flow Index (MFI) | Pane | 14 | line; levels 20/80 |
| 20 | Commodity Channel Index (CCI) | Pane | 20 | line; levels −100/+100 |
| 21 | Williams %R | Pane | 14 | line; levels −20/−80 |
| 22 | Rate of Change (ROC) | Pane | 12 | line; zero line |
| 23 | Chaikin Money Flow (CMF) | Pane | 20 | line; zero line |
| 24 | Awesome Oscillator | Pane | 5, 34 | histogram |

**Rendering and persistence:** indicator instances have stable IDs (e.g., `bollinger:20:2`), own color/style, and optional visibility. Layouts store active instances, pane assignment, params, and colors for the local workspace. Max three oscillator panes; adding a fourth prompts to replace/remove. Timeframe switches recompute values for the loaded interval (do not naively resample computed indicators).

---

## 10. Forecast system (live "predictions")

This is the most trust-sensitive feature. Build it as a small, evaluated ML system — not a decorative gauge and not an LLM guessing prices.

### 10.1 What a forecast means

- Horizon targets are **simple returns** `r = close(t + h) / close(t) − 1`, where `close(t)` is the close of the last finalized bar and `h` is 5, 15, 30, or 60 minutes.
- `directionProbUp` is `P(r > 0)` (0% move threshold; fees/slippage are not modeled here and must be shown in the paper/what-if engines instead).
- `quantiles.p10`, `p50`, `p90` estimate the 10th, 50th, and 90th percentiles of `r`, forming an 80% interval. `expectedReturnBps` is the model-estimated mean in basis points. UI maps returns to prices via `anchorPrice × (1 + q)` and always shows anchor price and as-of time.
- Forecasts default to **regular trading hours** for equities/ETFs and all hours for crypto. Do not issue equity forecasts when the horizon would cross the session close or an overnight gap: if `t + h` is after today's regular close, return `abstain` with reason `horizon_crosses_close` (or `market_closed` outside RTH). This keeps the target well-defined and avoids pretending an intraday model handles overnight risk.
- Valid chart intervals: 1m → horizons 5m, 15m, 30m; 5m → horizons 15m, 30m, 60m. No forecasts on 15m/1h/1d in v1.

### 10.2 Update semantics ("real time" without lying)

1. On each finalized bar (within RTH for equities; any time for crypto), enqueue forecasts for all configured horizons after the late-trade watermark passes. Never during a closed market for equities.
2. Inference (the ML service over local HTTP, or the in-server baseline) returns one `Forecast` per horizon; persist, cache, publish via WS. Target: result visible within 1.5 seconds of bar finalization; tick/chart path must never wait on inference. If the ML service errors/times out, fall back to `baseline_drift_vol` for that horizon, mark the fallback in logs/model line, and never stall or blank the UI.
3. The Forecast tab shows the latest forecast and a countdown/next-update time. Cone overlay updates when a new forecast arrives. When the market closes or the data goes stale, clear/dim as specified in §7.7 / §7.6.
4. **No lookahead ever:** all features use bars with close time ≤ `asOf`; no partial next bar, no future rows, no full-dataset normalization, no target leakage. The forecast timestamp must equal the anchor bar's close time, never a wall-clock guess.
5. **Intrabar refresh is off by default.** Phase 4B may add opt-in 1 Hz preliminary updates from the forming bar, labeled `Preliminary · forming bar`, produced only by a model explicitly trained for partial-bar inputs. Until then, no fake movement between bar closes; the cone stays anchored and the countdown communicates freshness.
6. **No forecasts while warming up:** after a service restart or at the open, forecasts resume only once the required bar history/features and model state exist. Do not backfill fake live forecasts for bars already in the past.

### 10.3 Features (versioned, computed server-side in Python)

Start with a defensible, compact feature set for each interval; store `feature_schema_version`. Examples (final list documented in code and model card):

- **Returns/position:** log returns over 1, 3, 5, 10, 20 bars; close vs SMA20/SMA50 and VWAP in ATR units; overnight/intraday gap where applicable.
- **Momentum:** RSI(14), MACD histogram normalized by ATR, ROC(12), Stochastic %K minus 50.
- **Volatility:** ATR(14)% of price, realized volatility (20-bar), Bollinger bandwidth and %B, high-low range relative to ATR.
- **Trend:** ADX(14), (+DI − −DI)/ADX, SuperTrend direction, slope of EMA20 normalized by ATR.
- **Volume/liquidity:** log volume z-score vs trailing 20-bar median/MAD, OBV slope (10 bars normalized), MFI(14), relative volume vs same minute-of-day profile where history allows.
- **Calendar/session:** minutes since regular open, minutes until close, day-of-week, first/last 30-minute flags. No raw absolute price levels as features; scale invariance matters.
- **Instrument context:** asset-class indicator, trailing realized volatility bucket, and optional trailing beta/correlation features only if the corresponding index data is licensed. Keep v1 simple.

All rolling statistics must be computed causally. Fit scalers/encoders only on the training window and save them with the model artifact.

### 10.4 Models and baselines

- **Baseline 0 (`baseline_drift_vol`):** simple, transparent, always available. Direction probability is a smoothed trailing up-rate (e.g., Laplace-smoothed over the last 500 matching-horizon outcomes or time-of-day buckets); quantiles come from the empirical distribution of trailing h-minute returns over a recent, causal window. It is a legitimate benchmark, not a throwaway.
- **Candidate (`gbm_v1` or similar):** calibrated probabilistic classifier (logistic regression or gradient-boosted trees) for direction, plus quantile regressors optimized with pinball loss (or conformalized intervals) for p10/p50/p90. Prediction intervals must be calibrated on a time-ordered calibration slice, not the training set.
- Train pooled models per asset class and interval (equity/ETF 1m, equity/ETF 5m, crypto 1m, crypto 5m) with instrument-level causal features; if a symbol has too little history, use the pooled model with instrument context or abstain. Do not train a separate deep model per symbol in v1.
- **Champion rule:** a candidate replaces the baseline for an instrument/interval only if it beats the baseline out-of-sample on Brier score **and** pinball loss, with acceptable interval coverage (80% nominal, e.g., 75–85% empirical) over the evaluation window. Otherwise the product serves the baseline, with the baseline's scorecard. Report this automatically; never hand-pick a flattering window.
- **Abstain logic:** return `insufficient_data` when the required warm-up/model history is missing; return `abstain` with a specific reason when features are missing/NaN, the market is closed or horizon crosses close, data is stale, liquidity/volatility is outside trained support, or a drift monitor has disabled the model. UI must distinguish these states.
- **No cherry-picked universes:** training/evaluation coverage and exclusions are listed in the model card. Include delisted or changed symbols where licensed history permits, or explicitly note survivor bias as a limitation.

### 10.5 Training, validation, and evaluation

- **Leakage-free splits:** time-ordered walk-forward. Never shuffle. Purge/embargo at least the maximum horizon plus feature lookback between train and validation/test to prevent label overlap. Test folds must occur strictly after all training data.
- **Data:** licensed historical bars from the provider/database, or generated fixture data in demo mode (clearly labeled demo/synthetic in the model card). Deduplicate, validate OHLCV invariants, exclude corrupted bars, and record dataset query/hash. Minimums are configurable; suggested defaults: ≥20,000 finalized 1m bars or ≥5,000 5m bars per pooled model, covering varied market regimes. Below threshold, serve the baseline or abstain.
- **Metrics (out-of-sample only):** direction accuracy with 95% Wilson CI, Brier score, log loss, AUC (diagnostic only), calibration curve and expected calibration error, 80% interval empirical coverage, mean pinball loss, median MAE in bps. Compare every metric to the baseline over identical rows. Save the full evaluation report under `docs/model-cards/` and serve it via API.
- **Live grading:** when a horizon completes, record the realized outcome against the stored forecast. Build a rolling scorecard (last 20 sessions and since-deploy) using only graded out-of-sample forecasts. If the live scorecard shows sustained degradation (configurable thresholds, e.g., Brier worse than baseline over 200+ outcomes or coverage <70%), surface a "Model underperforming baseline" warning and allow an operator setting to fall back to baseline globally. Do not silently retrain on live outcomes.
- **Retraining:** offline scheduled, not automatic on every new bar. Each retrain produces a new immutable model version, evaluation report, and model card; promotion is explicit. Inference always records the exact version and training cutoff.
- **Reproducibility:** fixed seeds where relevant, pinned dependencies, saved feature schema and artifact hash, deterministic evaluation given the same data. Training never runs in the request path.

### 10.6 Forecast chart cone

At each forecast update, anchor at the anchor bar's close (time + price) and project rightward for the selected horizon. Draw a translucent p10–p90 band (low opacity, cool accent that does not collide with candle up/down colors), a median path, and a small endpoint marker with the horizon label. For 5m/15m/30m forecasts on a 1m chart, render the furthest horizon in the rail as the main cone and mark the nearer horizons with small tags on the median path; a horizon selector in the Forecast tab can switch which horizon the cone displays. If the rail has no valid `ok` forecast, draw nothing.

```
 price
 686.74 ┤                              ╭─ p90  +0.37%
        │                           ╭──╯
 684.76 ┤   ▄▄█▀▀█▄▄▄▄▄▄▄        ╭──●╯   median +0.08%  (684.76)
 684.21 ┤   candles  █▄▄▄█▀▀▀──●
        │                    ╭──╮
 682.77 ┤                 ╭──╯  ╰─ p10  −0.21%
        └─────────────────┴──────────────▶ time
                        asOf 10:31:00 ET   +5 min → 10:36:00 ET
     model gbm_v1.3.0 · P(up) 56% · 80% interval · not a price target
```

- The band is a visual encoding of uncertainty, not a predicted path; the median line is a single statistical path, not a guarantee. Tooltip: model/version, probability, median, 80% range (prices + %), as-of, horizon end time, and "Not investment advice."
- Interpolate in the same scale the chart uses (linear/log) so the band's vertical mapping remains meaningful. Ensure the cone does not autoscale the entire chart down; include it in autoscale only within the visible range and gently, or allow the right price scale to expand by the visible cone bounds. Never let the cone obscure candles: band under price series with low alpha, median line thin, label placed with collision avoidance.
- If the chart is scrolled far into history or in Replay, only render cones for forecasts whose `asOf` is visible and, in Replay, point-in-time valid (§11.3). While data is stale, dim or hide the cone and mark it with the last update time; when the market is closed, no active equity cone is shown.

### 10.7 Text output in the UI: deterministic "Read" narrative and optional grounding

The primary text output is **required in v1, deterministic, and computed from the same state as the cards** in `packages/forecast-narrative` (or equivalent) with unit tests. It is not an LLM feature. Render it in the Forecast tab as the **READ** block with a copy button and as-of timestamp.

**Inputs to the READ generator**

- Latest valid forecasts for all configured horizons (probability, median return, p10/p90, status/reason, model version, as-of, next update time, anchor price).
- Current technical states from the server indicator snapshot: close vs session VWAP, EMA9/EMA21 or SMA20/50 relation, RSI(14) value, MACD histogram sign, ATR% and Bollinger bandwidth state, relative volume if available.
- Data/session state: live/delayed/demo/stale, market open/closed, forming vs closed-bar basis.

**Generation rules**

1. **Bias vocabulary (probability bands).** Never say "will," "guaranteed," "strong buy," or "signal." Use: `P(up) ≥ 0.65` → "strong upward tilt"; `0.55 ≤ P(up) < 0.65` → "modest upward tilt"; `0.45 < P(up) < 0.55` → "no clear directional edge" (say "near a coin flip" if 0.48–0.52); `0.35 < P(up) ≤ 0.45` → "modest downward tilt"; `P(up) ≤ 0.35` → "strong downward tilt." Report the probability alongside the words, e.g., "56% up over 5 minutes."
2. **Horizon agreement.** If all `ok` horizons lean the same way, describe the range ("Modest upward tilt across 5–30m"). If they disagree, say "mixed horizon signals" and name the split. If some horizons abstain, say which and why in one short clause; never fill in numbers for abstained horizons.
3. **Range always included.** State the nearest horizon's 80% range in % and price. E.g., "The 5m 80% range is −0.21% to +0.37% (682.77–686.74)." This prevents the bias phrase alone from sounding certain.
4. **Technical context (short).** Up to two factual clauses from the Technicals summary: trend (above/below VWAP and EMA/SMA relation, optionally ADX) and momentum (RSI value with neutral/overbought/oversold word, MACD histogram sign), plus volatility when notable (ATR% of price, Bollinger width state). Use computed numbers; do not editorialize or predict from them.
5. **Freshness/session.** Always end with next update or a status reason: "Next update at 10:32 ET (bar close)." For market closed: "Market closed — forecasts resume after the open." For stale: "Data stale since 10:31:12 ET; last forecast 10:31:00 ET — treat as outdated." For insufficient data: "No estimate yet — warming up (needs 240 more 1m bars)." For demo: prefix "Demo data."
6. **Disclaimer.** Append "Not investment advice." or show it as persistent adjacent microcopy; the copy button includes it.
7. **Length and stability.** 2–4 short sentences (≤ ~70 words), plain language, no unexplained acronyms beyond standard ticker/timeframe terms. Keep sentence order stable so a reader can scan it in under three seconds. Update on the same cadence as the forecast/indicator snapshot; if only the forming-bar indicators changed and forecasts did not, update the trend clause but keep the forecast sentence and as-of time unchanged. Copy produces plain text with the as-of time, model/version, and disclaimer.

**Example — valid forecast:**

> **Read · as of 10:31:00 ET:** Modest upward tilt across 5–15m; 30m is near a coin flip. 5m probability is 56% up, with an 80% range of −0.21% to +0.37% (682.77–686.74). Price is above VWAP and EMA 9; RSI 58 is neutral and MACD histogram is positive. Next update at 10:32 ET (bar close). Not investment advice.

**Example — abstain / closed:**

> **Read · as of 15:58:00 ET:** No new equity forecast — the next 5m–60m horizons would cross today's regular close. The last valid 5m estimate was 55% up with an 80% range of −0.18% to +0.30%. Session indicators are final; forecasts resume after the open. Not investment advice.

**Example — stale:**

> **Read · data stale since 10:31:12 ET:** Showing the last forecast from 10:31:00 ET (56% up, 5m, 80% range −0.21% to +0.37%). Trend and momentum readings are from the last good update and may be outdated. Next retry is automatic. Not investment advice.

**Optional LLM narration (Phase 6, off by default):** If added, it receives only the fixed JSON payload of computed values and may only rephrase the deterministic READ; the server validates that no new numbers, tickers, recommendations, or certainty language appear, and always offers the deterministic version. Never allow free-form prompts that ask the model to "predict," "pick a trade," or "tell me what to buy." If validation fails or the model is unreachable, show the deterministic READ. Alert messages, rule descriptions, what-if summaries, and model-card notes are also deterministic templates.

---

## 11. Chart Recap: deterministic replay and what-if analysis

Chart Recap is a teaching and research tool, not a time machine for proving a strategy would have worked. Label it clearly at all times.

### 11.1 Session setup

- Entry points: top-bar **Replay**, or a symbol's calendar button. Setup sheet asks for instrument (defaults to focused symbol), date (defaults to the most recent completed regular session with data), interval (`1m` or `5m`; default 1m), and session coverage (`regular` default; `extended`/`all` when data exists). For crypto, date is a UTC calendar day and session coverage is a single 24-hour session.
- Validate availability via `GET /api/v1/recap/...`; unavailable dates (weekend/holiday/no data) show why and suggest the nearest valid session.
- Load bars for the session plus a **warm-up lookback** (at least the maximum indicator warm-up + forecast lookback) from prior licensed history, so indicators are valid at the first visible bar. Warm-up bars are not displayed as part of the replay day but are available for computation. If warm-up data is unavailable, start with indicators in warm-up and say so.

### 11.2 Replay clock and controls

- `cursorTs` is the replay clock. A bar with open time `t` and duration `d` is visible/finalized when `t + d <= cursorTs`. The last closed bar determines `lastClosedBar`. The forming candle during replay (if enabled as a visual choice) may show only aggregated data up to cursorTs within the next bar if tick-level history is available; otherwise only show closed bars. Default: closed bars only, with the next bar appearing when its open time is reached but no inside-bar tick animation unless the provider supplies historical trades.
- Controls: Play/Pause, Step Back (one bar), Step Forward (one bar), speed `1×, 2×, 5×, 15×, 30×`, scrubber, Restart, Exit. At `1×`, one replay minute advances per real second; higher speeds multiply clock advancement, not the number of bars skipped in computation. Playback advances using `requestAnimationFrame`/timer deltas from the **replay clock**, never by dropping computation steps. If rendering can't keep up at 30×, advance multiple bars per frame with indicator state updated for every bar.
- Start paused at session open (or 15 minutes into the session, configurable) so the user sees the setup and can press Play. Space toggles playback; arrow keys step when paused. The current time, speed, and mode badge are always visible. When playback reaches the end, show "Session complete" and stop.
- Scrubber seeking must be fast: rebuild indicator/event/forecast state from a checkpoint at or before the target cursor, then step forward. Checkpoints every N bars (e.g., 250) or the session start. No network calls during playback once session data is loaded.

### 11.3 Determinism and no-lookahead guarantees

- Indicators and any chart overlays visible at `cursorTs` are computed **only** from bars with close time ≤ `cursorTs` (plus warm-up bars that close before session start). No wall clock, `Math.random`, locale-dependent math, or network-state dependence in the replay engine. Use seeded randomness only where an algorithm requires it and document it.
- Seeking backward then forward must reproduce identical indicator/event/forecast state as playing straight through. Test this property.
- **Point-in-time forecasts:** forecasts shown in Replay must have been produced by a model trained only on data available before their `asOf` and stored as walk-forward artifacts keyed by `(instrumentId, interval, asOf, horizonMinutes, modelVersion)`. If no point-in-time forecast exists for a bar, show "No historical forecast available for this bar" and render no cone. Never apply the currently deployed model to past bars in normal Replay. If a "research illustration" toggle is added later to show retrospective model output, it must be off by default, visibly labeled "Retrospective — uses later training data; not a valid historical forecast," and excluded from scorecards.
- **Events** are deterministic functions of data visible at their timestamp. A rule triggered by bar close is plotted at that bar's close time and, for any simulation, can only be acted on at the next bar's open or later.

### 11.4 Recap events

Ship a small, transparent rule set (config-driven, versioned IDs), e.g.:

- RSI(14) crosses below 30 or above 70 (bar close).
- Close crosses above/below session VWAP.
- EMA(9) crosses EMA(21); MACD line crosses signal.
- Forecast `directionProbUp ≥ 0.60` or `≤ 0.40` with `status = ok`.
- ATR(14) jumps more than 25% above its 20-bar average (volatility expansion).
- Session opening range breakout (first 15 minutes high/low) on 5m bars.

Each event shows a marker on the chart (distinct shapes per family, toggleable rule groups) and a tooltip with the rule name, human-readable rule text, timestamp, price, and linked forecast if any. Call them **"Rule-triggered study events"**, not "professional trades" or "buy signals." A rule set must include every trigger it generates in a selected date range; no hand-picking winners. Summary shows counts by rule, not a profit claim.

### 11.5 What-if simulator

Purpose: let the user inspect a counterfactual from a rule-triggered event with explicit, conservative assumptions.

- **Underlying what-if:** choose an event, choose Long or Short (educational counterfactual, not available in the paper account unless later supported), size in dollars or shares, and an exit rule: horizon bars, target/stop multiples of ATR, or manual exit bar. Entry is the **next bar's open after the event close plus slippage**, never the event bar's close or an intrabar price that occurred before the trigger. Exit at the specified bar's open/close plus slippage (or first touch of stop/target with a documented conservative fill rule; if stop and target could both be hit in the same bar without tick data, assume the stop is hit first). Deduct commissions/fees config. Show entry/exit, gross and net P&L, MFE/MAE (max favorable/adverse excursion) from the bars held, and an equity sparkline across all simulated trades for the selected rule set. No compounding fantasy by default; report per-trade results and a simple fixed-size cumulative curve.
- **Options what-if (Phase 6, optional and gated by data):** only if a licensed vendor provides historical options chains with timestamps and bid/ask (and ideally Greeks/IV). User selects a rule event, contract (or ATM ± N strikes / nearest expiry filter), call/put direction, and exit rule. Fill at ask for buys and bid for sells (plus configured slippage), never mid, with no same-bar lookahead: entry uses the first eligible quote after the signal, exit uses the first eligible quote after the exit condition. Show contract details, entry/exit quotes, multiplier, fees, and P&L. If historical chain data is unavailable, the UI disables the tab with a clear explanation; **never synthesize option prices**. Clearly state that options results are highly sensitive to spread, fills, and data quality and are not representative of live execution.
- Every result gets a persistent banner: "Hypothetical replay using historical data. Hindsight simulation, not a track record. Fees/slippage assumptions shown." Do not rank events by realized profit by default; default list is chronological. Export CSV is allowed if labeled "simulated recap."

### 11.6 Replay UI details

- Chart header shows replay date, session, interval, and "REPLAY" chip. Price/quote header in replay reflects the last closed bar (or latest bar up to cursor) and is labeled with replay time, not live time. Bid/ask and live-style spread are hidden unless historical quote data exists (then label source).
- Right rail title **Recap** shows: event list (chronological, filterable by rule family), selected event details, what-if form/results, and a link to the point-in-time model card for any displayed forecast. Technicals tab works exactly as in live but computed from replay state.
- Paper tab in replay uses a separate **replay paper account** for that session (reset on new session by default), so replay trades never mix with live-paper P&L.

---

## 12. Paper trading (simulated only)

- **Account:** one local `live_paper` account for the owner, default starting balance **$10,000** (`PAPER_STARTING_BALANCE`), reset with confirmation. Each replay session gets its own reset-able paper account. No deposits/withdrawals beyond reset; no margin, shorting, options, or real broker integration. All execution goes through `ExecutionAdapter`; only `PaperExecutionAdapter` exists in v1.
- **Order ticket:** side Buy/Sell, quantity in shares/units or dollar notional for crypto (if fractional supported), estimated cost/fees, available cash, buying power (equals cash; no margin), current simulated bid/ask or last ± slippage, and a freshness warning if the quote is stale. Market orders only in v1, regular session only for equities/ETFs (crypto 24/7). The Confirm button shows a pre-trade summary and is disabled when the market is closed for that instrument or the quote is stale/invalid. Demo mode is allowed, but the ticket and confirmation must say "Demo prices — simulated."
- **Fill model (documented, deterministic given inputs):**
  - Equity/ETF: buys fill at fresh ask if a valid ask exists, otherwise fresh last + `slippageBps`; sells fill at bid if valid, otherwise last − `slippageBps`. If spread is crossed/invalid or quote older than the configured freshness window (e.g., 5s; for replay, use last bar close and disclose), reject with `STALE_QUOTE` or use last bar close in Replay with explicit "bar-close fill."
  - Crypto: same logic with quote/last and asset-specific slippage/fees. Fractional quantities permitted with precision limits.
  - Fees: configurable per asset class (e.g., equities $0 commission + regulatory fee bps; crypto taker fee bps). Fees are stored on the fill and deducted from cash; UI shows the fee assumptions.
- **Validation:** positive finite quantity, sufficient cash including fees for buys, sufficient position for sells (long-only), tradable instrument, market-session check, fresh/valid quote, price sanity bounds (reject zero/negative or >20% away from last valid price unless configured), idempotency key to prevent duplicate submissions. Rejected orders return a clear code and message; never partially mutate state.
- **Accounting:** weighted-average cost basis for positions; buys increase cost basis and cash outflow including fees; sells reduce quantity, realize P&L net of fees, and credit cash; unrealized P&L marked from latest valid quote; equity = cash + marked position value; realized + unrealized P&L ties out to equity minus starting balance (fees included). Use integer/decimal-safe arithmetic (e.g., store money in decimal strings or minor units; never rely on binary float accumulation for ledger totals). Unit values can be fixed-point integers; document precision.
- **Concurrency and persistence:** each order executes in a database transaction with a per-account lock/version check. Fill and ledger entry are written atomically. Replays create separate accounts. On restart, balances reconcile from ledger entries. Reset writes a new reset epoch rather than deleting audit history (or archives it).
- **UI:** Account summary (equity, cash, buying power, realized/unrealized/total P&L, day P&L, positions with qty/avg cost/last/market value/P&L), order ticket, order history with status/fill details, trade log, reset, optional CSV export. P&L colors follow the same accessible scheme. No win-rate or "beating the market" celebration. Clearly state "Paper trading. Simulated fills and fees. No real orders are placed."
- **Scope rule:** paper P&L is never combined with forecast scorecards in a way that implies the model generated the trades. If a future feature auto-trades forecast rules in paper, label it separately, predefine rules, and include all triggers and costs.

---

## 13. Backend API and persistence

All endpoints and `/ws` are served by `apps/server` (Fastify) in the personal build. Use REST for reads/writes and WS for streaming. Responses use `{ data, meta? }`; errors use `{ error: { code, message, details?, retryable, requestId } }`. Version under `/api/v1`. Validate every input with Zod. There is no per-user authorization layer because there is one local owner; security instead means binding to localhost/private network, keeping vendor keys server-side, and validating all input.

### 13.1 REST endpoints (minimum)

| Method & path | Purpose |
|---|---|
| `GET /api/v1/instruments/search?q=&assetClass=&limit=` | Typed search over local catalog + provider, returns `Instrument` results. |
| `GET /api/v1/instruments/:instrumentId` | Instrument metadata, trading calendar, tick size, current session status. |
| `GET /api/v1/session/:instrumentId` | Current/next session schedule (pre/RTH/post/closed), next open/close, early-close flags, extended-hours entitlement. |
| `GET /api/v1/bars/:instrumentId?interval=&from=&to=&limit=&session=` | Historical bars for chart/warm-up. Bounded ranges, max limit (e.g., 20,000), cursor paging. |
| `GET /api/v1/quote/:instrumentId` | Latest quote/session snapshot for initial paint. |
| `GET /api/v1/forecast/:instrumentId?interval=&horizonMinutes=` | Latest forecast(s) + model metadata. |
| `GET /api/v1/drawings?instrumentId=` / `POST` / `PATCH /:id` / `DELETE /:id` | Drawing CRUD with optimistic version checks. |
| `GET /api/v1/layouts/:id` / `PUT /api/v1/layouts/:id` | Save/load indicator sets, pane layout, theme, chart prefs for the local workspace. |
| `GET/POST/PATCH/DELETE /api/v1/watchlists...` | Watchlist and items; default watchlist created on first run. |
| `GET/POST/PATCH/DELETE /api/v1/alerts...` plus `GET /api/v1/alerts/events` | Create/list/pause/delete alerts and read the trigger log. |
| `GET /api/v1/models/:modelVersion` / `GET /api/v1/scorecards?...` | Model card, evaluation metrics, rolling out-of-sample scorecard. |
| `GET /api/v1/recap/:instrumentId?date=&interval=&session=` | Session bars, warm-up metadata, point-in-time forecasts, rule-triggered events, available what-if data (incl. options license flag). |
| `POST /api/v1/recap/what-if` | Server-side what-if simulation (enforces no-lookahead fills server-side). |
| `GET /api/v1/paper/account` / `POST /api/v1/paper/account/reset` | Local live-paper account summary/reset. |
| `POST /api/v1/paper/orders` / `GET /api/v1/paper/orders` / `GET /api/v1/paper/fills` | Submit simulated market order (idempotency key), list orders/fills. |
| `GET /healthz`, `GET /readyz`, `GET /metrics` | Liveness, readiness (DB, provider, ML service optional/required per mode), lightweight metrics. |

**Local access model:** bind `127.0.0.1` by default (`HOST` env). The app has no signup/login. If you want to reach it from another device, use a private overlay network (e.g., Tailscale) or put it behind an authenticated HTTPS reverse proxy; if so, add CSRF protection for cookie-authenticated mutations and never expose `/ws` or `/api` unauthenticated. If the app ever becomes multi-user, that is a separate project: add OIDC/email auth, per-user data scoping, business data licenses, and authorization tests before exposing it to anyone else.

### 13.2 Database tables (minimum)

- `instruments` (id PK, symbol, name, asset_class, exchange, currency, timezone, tick_size, tradable, metadata jsonb).
- `instrument_aliases` (alias normalized, instrument_id) for symbol search.
- `bars` (instrument_id, interval, t, o,h,l,c,v, session, is_closed, source, updated_at; PK `(instrument_id, interval, t)`); partition or Timescale hypertable if volume warrants. Intraday and extended-session bars are distinguished by `session`.
- `drawings` (id, instrument_id, kind, points jsonb, style jsonb, locked, visible, z_index, version, created_at, updated_at).
- `layouts`, `watchlists`, `watchlist_items`, `settings` (single local workspace).
- `forecasts` (id, instrument_id, interval, as_of, horizon_minutes, model_key, model_version, status, reason, anchor_price, direction_prob_up, expected_return_bps, p10, p50, p90, is_intrabar, training_cutoff, created_at; unique on `(instrument_id, interval, as_of, horizon_minutes, model_version)`).
- `forecast_outcomes` (forecast_id PK/FK, realized_return, direction_correct, inside_p10_p90, scored_at) — idempotent grading.
- `model_registry` (model_version PK, model_key, asset_class, interval, status, artifact_path/hash, feature_schema_version, training_cutoff, metrics jsonb, created_at, promoted_at).
- `recap_events` (instrument_id, session_date, interval, ts, rule_id, payload jsonb; unique on `(instrument_id, session_date, interval, rule_id, ts)`), regenerable from bars + forecasts.
- `alerts` (id, instrument_id, kind, params jsonb, one_shot, cooldown_sec, status, created_at, expires_at) and `alert_events` (id, alert_id, triggered_at, trigger_ts, trigger_price, context jsonb, delivered_at, dedupe_key unique).
- `paper_accounts`, `paper_orders`, `paper_fills`, `paper_positions`, `paper_ledger_entries` with money/quantity stored as fixed-point integers or exact decimal strings and constraints/checks.
- `audit_events` for resets, order actions, alert changes, and model promotions.

Migrations run via `pnpm db:migrate` (or equivalent); run them as a separate step before starting the server. Use foreign keys and indexes supporting the query patterns above (e.g., bars by instrument+interval+t, forecasts by instrument+interval+as_of).

### 13.3 Caching and consistency

In the personal build, an in-process cache holds the latest quote, indicator snapshot, latest forecasts, session status, and a bounded recent-message ring buffer per instrument. Redis is optional and only useful if processes are split. Cache is never the system of record for bars, forecasts, drawings, alerts, or money. Forecast and alert-event writes use upsert-on-conflict so retries are idempotent. Paper transactions use Postgres transactions. After a restart, services recover from Postgres + provider REST snapshots without data corruption.

---

## 14. Security, privacy, and trust (personal-use edition)

- **Secrets:** vendor API keys, DB URLs, and model tokens live only in server-side env/secret storage; never in the web client, logs, error messages, screenshots, or committed files. Validate env at boot and fail clearly if a live provider is selected without credentials. Do not silently fall back to Demo; fallback only when explicitly configured. `.env` is gitignored; `.env.example` contains names only.
- **Local-first network posture:** bind `127.0.0.1` by default. Do not expose the server to `0.0.0.0` or the public internet without an auth layer. For remote access, use a private network (Tailscale/WireGuard) or an authenticated HTTPS reverse proxy. Keep dependencies patched; this app has no multi-user auth to get wrong if you leave it local.
- **Web hardening (cheap, worth doing):** strict CSP and security headers, same-origin/CORS allowlist, WebSocket `Origin` verification, Zod validation on every REST/WS input, body/frame size limits, rate limits on search/orders/WS messages, output encoding, dependency audit, parameterized SQL. No `eval` of user-provided indicator expressions. If exposed via cookie auth, add CSRF protection.
- **Accidental-loop protection:** symbol-search debounce; order submission idempotency; drawing payload size limits; replay range limits; WS subscription coalescing so rapid hotkey mashing doesn't leak timers or vendor subscriptions. These protect your own machine and vendor quotas.
- **Privacy:** the only data is your local workspace, preferences, drawings, alerts, and paper ledger. No third-party ad trackers, no selling data. Logs redact API keys and auth headers. Backups of Postgres contain your paper/trading notes, so store them privately.
- **Trust copy (non-removable, concise, linked to full risk disclosure):**
  - Footer/status strip: "Personal research tool. Not investment advice. Simulated trading. Forecasts are probabilistic and may be wrong."
  - Forecast card/footer: "Probabilistic estimate, not a recommendation. Model performance varies; see track record."
  - Replay banner: "Hindsight simulation from historical data. Not a track record."
  - Data badge: exact freshness/delay status from the provider; Settings → Data & Licenses lists provider, entitlements (e.g., "IEX only" vs "All US exchanges"), attribution, and limitations.
  - First-run modal (once per install, acknowledged with "I understand"): explains this is a personal educational/research tool, data may be delayed, forecasts are uncertain, paper trading is simulated, and past/simulated results do not predict future results.
- **No fabricated endorsements:** do not claim affiliation with TradingView, any exchange, or the Reddit author. Respect chart-library attribution (e.g., lightweight-charts NOTICE/link) and data-provider attribution/display clauses.
- **Model governance:** model registry, immutable versions, evaluation reports, rollback to baseline. Model promotion is explicit and logged. Publish limitations (regime shifts, news gaps, halts, liquidity, survivor bias) in the model card.
- **If this ever becomes non-personal:** multi-user or public use requires business data licenses, real auth/authorization, legal review of terms/privacy/risk disclosure, and likely a review of market-data display obligations. Do not repurpose a personal-use vendor plan for a public/commercial service.

---

## 15. Performance, reliability, and observability targets

**Latency and responsiveness (measure and report; p95 unless stated)**

| Path | Target |
|---|---|
| Provider event received by gateway → quote/bar update rendered in browser (same region) | ≤ 250 ms |
| Finalized bar → indicators snapshot rendered | ≤ 500 ms after bar close (once bar is finalized) |
| Finalized bar → forecast rendered (when queued normally, single active symbol) | ≤ 1.5 s; inference itself ≤ 500 ms typical |
| Time from symbol selection to first chart paint (warm cache, existing history) | ≤ 1.5 s; cold ≤ 5 s on broadband |
| Watchlist hotkey hop (next symbol → bars + quote + indicator snapshot painted, data cached) | ≤ 1.0 s |
| Reconnect after transient drop | First retry within 0.5–1 s with jitter; state reconciled within 3 s of restored network |
| UI interaction feedback (hover, tab, tool select) | ≤ 100 ms |
| Chart pan/zoom with 10,000 bars | 60 fps target on a typical 2024+ laptop; no long tasks > 100 ms during steady streaming |
| Memory growth over a 2-hour live session | Stable (no unbounded arrays/listeners/timers); heap growth explained only by intended history |

**Reliability and quality**

- No unhandled promise rejections or silent data errors. Every failed fetch/WS subscription/simulation has a surfaced state and retry path.
- Tick rendering must not trigger a full React tree render per tick. Keep high-frequency quote/bar data in a store/chart adapter with fine-grained subscriptions; throttle numeric text in the rail to ~4 Hz; update canvas imperatively via `requestAnimationFrame`.
- Run indicator and forecast work off the interaction path: server-owned live computation; Web Worker for replay/batch calculations and large chart computations if needed.
- Load test: at least **10 concurrent browser tabs/WS connections** (the expected personal ceiling is 1–3) and **50,000 normalized trade/quote events per minute for one active instrument** (burstier than a typical SPY tape, which stresses coalescing) on a laptop-class server, with p95 fan-out latency under budget, bounded queues, and stable memory over 2 hours. Drop/coalesce stale quote intermediates rather than growing memory. Document measured limits.
- **Observability:** structured JSON logs (Pino) with request/connection/instrument correlation IDs; counters/timers for provider messages/sec, validation failures, aggregation lag, WS connections, subscription churn, reconnects, resyncs, forecast latency/status counts, outcome grading lag, model scorecard, paper order rejects, and DB health. `/healthz` shallow; `/readyz` checks Postgres and provider readiness (and reports optional ML-service status). Surface feed-staleness and forecast-failure banners/alerts in the UI and logs. Never log secrets or raw authorization headers.

---

## 16. Testing strategy

At minimum, automated tests must cover the following. Tests run in CI (lint → typecheck → unit/integration → build → Playwright E2E). E2E runs in Demo Mode with a deterministic seed and injected clock where possible.

- **Contracts:** Zod schema round-trips; WS discriminated unions reject malformed/unknown messages; REST error envelope.
- **Bar aggregation:** trades → 1m OHLCV invariants; rollups to 5m/15m/1h/1d; duplicate/out-of-order/late events; gap detection and backfill; session boundaries, DST transitions, half-days, crypto UTC days; provider bar reconciliation. Property-based randomized tick-stream tests for invariants (volume sums, high ≥ low, final close = last trade, idempotent replays).
- **Calendar and closed-market state (new, critical):** pre-market/RTH/after-hours/closed/early-close/holiday/DST transitions using a fixture calendar; no new equity bars or forecasts after the close; final candle finalized; session indicators finalize and reset at next open; Extended toggle only with entitlement; market orders reject `MARKET_CLOSED`; watchlist mixed equity+crypto behavior; pre-open warm-up; provider drop during RTH shows STALE, not CLOSED; next-open auto-recovery.
- **Indicators:** golden reference tests across all 24 indicators; warm-up nulls; incremental update equals batch recompute at every bar; flat/zero-volume edge cases; forming-bar tagging; session reset for VWAP/profile/pivots; no mutation of input arrays.
- **Forecast integrity (critical):** for every horizon, build features/forecast at `asOf`, then mutate all rows with timestamp after `asOf` (and randomize future rows) — outputs must be identical. Walk-forward split test ensures no training row's label overlaps evaluation. Calibration/conformal tests. Baseline deterministic tests. Outcome grading idempotency. Champion/baseline selection uses out-of-sample metrics only. ML-service-down fallback to baseline is tested.
- **Forecast narrative:** snapshot tests for READ generation across probability bands, horizon disagreement, abstain, insufficient, stale, closed, demo, and valid cases; asserts numbers match the structured forecast, no certainty/advice words, disclaimer present, deterministic across repeated runs; if optional LLM narration exists, rejects introduced numbers/advice and falls back to deterministic text.
- **Alerts:** each alert kind evaluated on fixture ticks/bars/forecasts; no trigger on stale/demo-closed data, no duplicates under cooldown, crossing vs state semantics, persistence across restart, replay never fires live alerts, missed-during-disconnect behavior.
- **Replay determinism:** play continuously to bar N vs seek forward vs seek back-then-forward yields identical indicator, event, and forecast state; no wall-clock access in replay module (lint/test enforcement via injected clock). Point-in-time forecast artifacts only; no retrospective model output by default.
- **What-if no-lookahead:** entry never earlier than next bar open after signal; same-bar stop/target ambiguity resolves to stop; fees/slippage applied; options disabled without license data.
- **Paper ledger:** decimal/fixed-point accounting identities; buy/sell/fees/realized/unrealized; oversell, insufficient cash, stale quote, closed market, duplicate idempotency key; concurrent orders cannot overspend; reset archives/creates a clean epoch; restart reconciles from ledger.
- **Realtime resilience:** WebSocket drop/reconnect/resubscribe, duplicate frames, sequence gap → REST resync, stale feed → STALE badge, forecast/resync race. Simulated with fake timers/clock, not `sleep`-based flakiness.
- **Provider adapters:** contract tests with recorded/sanitized fixtures for each adapter (Alpaca, Massive, Coinbase public WS, Twelve Data) mapping vendor payloads into our contracts; verify entitlement/freshness labeling (IEX-only vs consolidated, delayed) and subscription cleanup on symbol switch; no live vendor calls in CI.
- **Frontend/E2E:** Demo Mode boot; search and focus `SPY`; watchlist hotkey hop; quote/candle update visibly; add/remove indicators and reload persistence; draw/edit/delete a trendline and reload; forecast card + READ + cone render/abstain properly; Market Closed simulation across UI; alert create/trigger/cooldown; Replay setup → play/pause/step/seek → event markers → exit; paper buy/sell updates balances; keyboard shortcuts; responsive 1280px and 1024px layouts; no console errors.
- **Accessibility:** axe checks on core pages (no serious violations), keyboard-only path for search/mode switch/replay/order ticket, visible focus, reduced-motion mode.
- **Security checks (personal scope):** server binds `127.0.0.1` by default; no vendor keys or DB URLs in the client bundle/logs; input fuzzing for search/WS/order params; CSP smoke test; no live-order/broker endpoints exist; WS origin check.
- **Visual regression (optional but valuable):** Playwright screenshots for forecast ok/abstain/closed, replay mode, stale/disconnected, paper ticket, active-trader layout with watchlist metrics.

---

## 17. Delivery plan

Build in vertical slices. Each phase must end with a running app, passing tests, and updated `README.md`/`docs/adr`. Do not defer all testing or polish to the end.

| Phase | Build | Exit criteria |
|---|---|---|
| **0. Foundation** | Repo scaffold (Vite web + Fastify server + `services/ml` placeholder), tooling, CI, docker-compose (Postgres; ML sidecar optional), env validation, health endpoints, demo provider seed, design tokens, layout shell with mode/status pills. | Fresh clone runs with documented commands in Demo Mode; lint/typecheck/build/tests green in CI; health checks pass; server binds `127.0.0.1`. |
| **1. Data spine** | Contracts, provider interface + demo provider + one real provider adapter (default target: Alpaca; add Coinbase public WS for crypto if time), bar aggregator + rollups, persistence, tick router, calendar/session state machine, forecast stub/baseline interface, REST bars/search/quote/session, WS gateway protocol and resync behavior. | Mock/recorded provider tests pass (trades → finalized/rolled-up bars, gaps, late data, closed-market transitions, early close, DST); WS delivers live quotes/bars and survives reconnect/resync; Demo Mode drives real pipeline. |
| **2. Focus Mode + active-trader MVP** | Web app shell, command palette/search, watchlist multiplex with active metrics and hotkey hopping, quote header with tick updates, chart with timeframes/candles/volume/crosshair using lightweight-charts v5, connection/freshness/stale/closed/pre/post states, symbol switch race safety, bottom strip, session handling, local persistence for watchlist/layout. | In Demo Mode and with the configured live provider, selecting one symbol shows live-updating quote and candle; switching symbols leaves zero stale subscriptions/timers; closed-market UI behaves per §7.7; disconnect/reconnect recovers correctly. |
| **3. Indicators & drawings** | Full indicator library (24) with tests, server snapshot engine and shared client engine, indicator manager/presets (including "Intraday Active"), panes, Technicals tab/summary, drawing tools + persistence + undo/redo, layouts. | All indicators pass golden tests; live and historical/replay computations match; add/remove/reload works; drawings restore identically after reload and zoom/timeframe switch. |
| **4. Forecast system + READ** | ML service, feature pipeline, baseline + candidate training/evaluation CLI, model registry/cards, inference API with baseline fallback, scheduling after finalized bars, WS forecast updates, Forecast tab (ok/abstain/insufficient/closed), forecast cone, deterministic READ narrative + tests, outcome grading, rolling scorecard. | No-lookahead and walk-forward tests pass; every displayed number matches a stored versioned forecast; baseline fallback works when no trained model meets the champion rule; READ text matches structured numbers and prohibited-word tests pass; cone renders only for valid forecasts; honest scorecard present. |
| **5. Chart Recap** | Replay engine in Worker with checkpoints, setup sheet, playback controls, point-in-time forecast artifacts, rule-triggered events, Recap tab, deterministic tests, underlying what-if simulator. | 1m/5m replay is deterministic under play/step/seek; no live subscriptions in replay; no cone without point-in-time forecast; events follow documented rules; what-if fills next bar open with assumptions and labels. |
| **6. Paper, alerts, multi-chart, polish** | Paper accounts/orders/fills/ledger + UI; server-side alerts (price/indicator/forecast/volume, in-app + browser notifications, alert center/log); Multi-Chart Mode (up to 4 panes, focused realtime); optional light theme; optional grounded LLM summary; optional options what-if behind license flag; CSV exports. | Paper accounting tests pass including concurrency/idempotency; multi-chart crosshair/time sync works; alert rules/cooldown/dedupe tests pass and evaluation doesn't block ticks; all core flows meet accessibility and visual polish bar. |
| **7. Personal hardening** | Load/chaos tests on laptop-class hardware, security review of local exposure/secrets, input limits, observability/log review, backup/restore instructions, final E2E suite, README screenshots/architecture, data-license verification, provider entitlement checklist. | Latency budgets measured and documented; local server not publicly exposed by default; fresh `docker compose up` runs migrations and passes smoke tests; all disclosures and closed-market behaviors verified; Definition of Done signed off. |

If time is constrained, deliver Phases 0–5 excellently before starting Phase 6. Do not ship a half-working forecast, replay, narrative, or paper ledger by cutting integrity tests. Alerts can move earlier (Phase 2.5) if active-trading usability depends on them, but they must stay server-evaluated.

---

## 18. Definition of Done

The build is complete only when every applicable item is true and demonstrable:

**Onboarding and runtime (personal scope)**

- [ ] Fresh clone starts in Demo Mode with no API keys using the README instructions; `docker compose` services (web/server/Postgres, ML optional) become healthy; migrations run cleanly.
- [ ] Single-owner workspace: no signup/login/roles/billing; server binds `127.0.0.1` by default; local settings/drawings/watchlists/paper account persist across restart.
- [ ] A first-run modal explains personal research/educational use, data delays, forecast uncertainty, simulated paper trading, and not-investment-advice; footer microcopy is always present.
- [ ] Demo Mode banner is unmistakable and Demo prices never appear as LIVE. No vendor secrets exist in client bundles, logs, or committed files.
- [ ] Settings → Data & Licenses shows the active provider, exact entitlement/delay (e.g., "IEX only" vs "All US exchanges"), and attribution; no credential values are shown.

**Focus Mode, active-trader workflow, and realtime**

- [ ] Searching `SPY` (or a demo instrument) and selecting it loads history, subscribes to live updates, and renders quote + chart + indicators + forecast within latency budgets.
- [ ] Only one full real-time symbol subscription exists per Focus Mode connection; switching symbols via click or `[`/`]` cleans up previous symbol state, timers, and in-flight requests and paints the cached new symbol within the hop budget.
- [ ] Timeframe hotkeys `1–5`, `G` jump-to-live, and `⌘K` search work without page reloads; typing in inputs is never hijacked.
- [ ] Watchlist shows last, % change, gap %, relative volume when available, session badge, and data-quality dot; it is sortable and quotes are multiplexed/throttled at ~1 Hz without per-row full subscriptions.
- [ ] Quote header, forming candle, and closed candles update correctly from WebSocket messages; closed bars never mutate unexpectedly; any late-data corrections propagate.
- [ ] Disconnects show `Reconnecting` with retained chart, then resubscribe and reconcile via REST/sequence replay. Sequence gaps trigger resync and never duplicate/skip candles silently.
- [ ] Statuses for Live, Delayed, Stale, Pre/AH, Market Closed, Demo, and Replay are accurate and visually distinct; stale handling is server-authoritative.

**Market closed behavior**

- [ ] At the regular close, the forming candle finalizes, no new equity bars/ticks appear, quote header shows closed + next-open countdown, and no fake updates or tick flashes occur.
- [ ] No new equity forecasts are generated while closed; expired forecasts are not shown as current; Forecast tab displays the resume-after-open message; crypto forecasts continue 24/7.
- [ ] Session indicators (VWAP, Volume Profile, Pivot Points) are labeled final and reset at the next open; pre-open warm-up and next-session transition work automatically (including "jump to live" if panned back).
- [ ] Extended-hours data/UI appears only with provider entitlement and `Extended` enabled, clearly labeled `PRE`/`AH`; early-close days, holidays, and DST are handled from the calendar and tested.
- [ ] Equity paper market orders reject `MARKET_CLOSED`; crypto continues; mixed watchlists mute equities while crypto rows update; provider outage during RTH shows STALE, not CLOSED.
- [ ] After close + watermark, close reconciliation/EOD finalization and forecast outcome grading run even if no browser is open.

**Chart, indicators, drawing**

- [ ] Timeframes 1m/5m/15m/1h/1d work with exchange-aware sessions, DST, half-days, and crypto 24/7 behavior.
- [ ] All 24 indicators have golden tests, warm-up handling, parameter editing, overlays/panes, state labels, and persisted layout configuration.
- [ ] Incremental live/replay indicator values equal batch values; no repainting of closed-bar values except explicit correction events.
- [ ] All drawing types create/edit/delete with undo/redo, survive reload, and stay anchored across zoom and timeframe switches. Persistence failures roll back with a visible message.

**Forecast integrity**

- [ ] Forecasts are generated only from finalized bars up to `asOf`; mutating future data does not change output (automated test).
- [ ] Every forecast shown or stored is versioned, has anchor price/quantiles/probability or a clear abstain/insufficient reason, and updates automatically at finalized bar close with a visible as-of time and next-update indicator.
- [ ] Model card and out-of-sample scorecard are reachable from the Forecast tab; baseline vs candidate comparison, sample size, evaluation window, calibration, and coverage are shown; baseline is served if the candidate did not beat it.
- [ ] Outcome grading runs idempotently after each horizon; live scorecard reflects graded forecasts; degradation produces a visible warning/fallback path.
- [ ] Forecast cone only appears for `status = ok`; it anchors at the correct bar and is clearly labeled; abstain states show no numbers; the cone visually encodes the 80% band and median, and is hidden/dimmed when closed/stale.
- [ ] **READ text output** is present, deterministic, matches the structured numbers, updates with forecasts, covers valid/abstain/insufficient/stale/closed/demo cases, copies with timestamp + disclaimer, is screen-reader accessible, and passes prohibited-certainty-language tests.
- [ ] ML-service outage/timeouts fall back to the in-server baseline without blanking or blocking the UI; fallback is visible in the model line/logs.
- [ ] No LLM generates numeric predictions; any optional summary is grounded, off by default, validated against introduced numbers/advice, and includes the disclosure.

**Replay**

- [ ] Replay supports any available symbol/date at 1m and 5m with play, pause, step, seek, restart, speed controls, and warm-up handling.
- [ ] Replay is deterministic: play/seek/step reproduce identical indicator/event/forecast state; no wall-clock or future-data dependence (automated tests).
- [ ] Point-in-time forecasts only; missing artifacts show a clear message; live subscriptions are off while in Replay.
- [ ] Rule-triggered events are transparent, versioned, complete for the rule set, and not labeled as advice or professional trades.
- [ ] What-if simulation uses next-bar-open-or-later entries, documented fees/slippage, conservative same-bar assumptions, and persistent hindsight labels. Options what-if is disabled unless licensed historical chain data exists and never fabricates prices.

**Paper trading**

- [ ] Default paper account starts at $10,000 (configurable), is labeled PAPER, and resets only with confirmation.
- [ ] Market orders validate freshness/session/cash/position/idempotency; fills include documented slippage and fees; accounting identities hold under unit/property tests and concurrent requests.
- [ ] Positions, cash, realized/unrealized/total P&L reconcile from persisted ledger after restart. Replay paper accounts are separate from live-paper accounts.
- [ ] `ExecutionAdapter` exists with only `PaperExecutionAdapter`; no broker endpoints, live-order buttons, or real-money credentials are present.

**Alerts (Phase 6)**

- [ ] Price, % move, VWAP-cross, RSI threshold/cross, MACD cross, volume spike, and forecast-probability alerts can be created, paused, deleted, and reviewed with trigger context.
- [ ] Evaluation runs server-side with persistent alerts, dedupe/cooldown, no stale-data triggers, no duplicate triggers, and documented missed-while-disconnected behavior; replay never fires live alerts; browser notifications degrade to in-app/live log when permission is unavailable.

**Quality gates**

- [ ] Lint, typecheck, unit/integration tests, ML evaluation/narrative tests, build, and Playwright E2E all pass in CI.
- [ ] Performance budgets in §15 are measured; results or documented deviations are in the README. No full React re-render per tick.
- [ ] Security checks pass for personal scope: binds `127.0.0.1` by default, rate limits, input validation, WS-origin check, no secrets in bundle/logs, no live-order/broker endpoints.
- [ ] Core pages pass axe (no serious/critical issues), work keyboard-only for primary flows, and respect reduced motion.
- [ ] README documents architecture (including why Vite over Next.js), setup, env vars, provider adapters/entitlements, data-provider addendum, commands, Demo Mode, model/evaluation workflow, limitations, and screenshots or a short GIF of Live + Replay + Forecast/READ + Paper.
- [ ] Data-license notes and `docs/adr/` decisions are current; model cards for active versions are committed/generated. No claims of guaranteed performance appear in UI or docs.

---

## 19. Agent working agreement

1. **Inspect first, then plan.** If the repo is empty, create `PLAN.md` mapping this brief's phases to concrete tasks and `docs/adr/0001-stack-and-boundaries.md` recording stack/charting/provider decisions. If code already exists, adapt to its conventions without discarding working user code.
2. **Build vertical slices.** Each phase should produce something runnable and testable. Never leave a page as a static mocked facade behind a "live" label. If a real provider key is unavailable, implement the provider interface plus Demo Mode and test with fixtures; do not block on credentials.
3. **Prefer boring, explicit code.** Shared Zod contracts, typed provider adapters, pure indicator functions, deterministic replay engine, transactional ledger. Keep high-frequency paths out of React state. Write comments for non-obvious financial/timezone/accounting logic.
4. **Never fake integrity.** Do not synthesize options prices, market data, model metrics, or "live" labels. Do not compute forecasts with future data. If a capability is blocked by missing licensing/data, surface a disabled state with an explanation and continue with the rest.
5. **Small, verifiable steps.** After each meaningful change run the relevant tests and typecheck. After each phase run the full suite and update docs/screenshots. Fix flaky tests rather than tagging/skipping them without a documented reason.
6. **Defaults over questions.** This document resolves most product decisions. Only stop for genuinely blocking issues (e.g., a real vendor contract question or a legal restriction); otherwise pick the documented default, record the decision, and proceed.
7. **Report honestly.** At handoff, summarize what works, exact commands to run it, test results, known limitations, and anything left incomplete. Do not claim a target was met without a measurement or test.

---

## 20. Open configuration decisions and defaults

Record user-supplied answers in `docs/adr/` or `.env.example`; use defaults until then.

| Decision | Default for build | Notes / how to change |
|---|---|---|
| Product scope | **Personal, single owner, local-first, active intraday trading; paper only** | No signup/billing/multi-tenant. Real broker execution is out of scope; add only via a future `ExecutionAdapter` project. |
| Market data provider | Build with **Demo**; default live adapter target **Alpaca** (US equities/ETFs); add **Coinbase public WebSocket** for crypto | Recommended paid plan for active US equities: **Alpaca Algo Trader Plus ($99/mo)** for consolidated real-time + unlimited WS symbols. Alternatives: **Massive Stocks Advanced (~$199/mo)** for full-tape API/history; **Twelve Data Pro ($99+/mo)** for multi-asset simplicity; **Databento** for depth/futures-oriented power use. Implement one adapter at a time; verify current pricing and terms before purchase. |
| Data delay / entitlements | Demo labels until a live provider is configured; real provider reports its own freshness | Alpaca Basic is IEX-only real-time with delayed SIP history — label it exactly. Show delay/entitlement on the data pill and Data & Licenses page. Never claim consolidated real-time when the plan is IEX-only or delayed. |
| Charting library | **`lightweight-charts` v5** (Apache-2.0, attribution notice/link required) behind `ChartAdapter` | Alternatives: TradingView Advanced Charts (gated license/attribution; 100+ indicators/drawings) or Highcharts Stock (commercial). Verify license terms before switching. Keep drawings/cone overlay logic in our packages; anchor to time+price. |
| Frontend framework | **Vite + React + TypeScript SPA** | Next.js only if you specifically want it; then keep the WS gateway in a long-lived Node server/custom server and render chart modules client-only. Not suitable on serverless-only hosting. |
| Backend topology | Single **Fastify** server (`apps/server`) with REST + `@fastify/websocket`/`ws` + ingestion + scheduler; **PostgreSQL**; optional Python ML sidecar | No Redis required for personal use; add only if splitting processes. Keep modules clean inside the server. |
| Access / auth | **No login.** Bind `127.0.0.1`; no public exposure | For access from other devices use Tailscale/WireGuard or an authenticated HTTPS reverse proxy. Do not port-forward the server unauthenticated. |
| Deployment target | Local Docker Compose (server + web + Postgres; ML optional) on laptop or home machine | If remote-hosted, keep it private (VPN/private network), add TLS at the proxy, back up Postgres, set secrets in env/secret store, and place the host near the data provider. |
| Options historical chain data | Disabled | Only enable options what-if if a licensed vendor provides timestamped historical NBBO/quote data (Massive Options or similar) and terms allow it. Never fabricate. |
| Forecast cadence | Finalized bars only; intrabar off | Optional 1 Hz preliminary intrabar mode requires a model validated on partial-bar inputs. Baseline computes in-server; ML sidecar optional. |
| READ text output | **On (deterministic, required)** | Optional LLM narrations off by default; grounded rephrasing only. |
| Paper starting balance | `$10,000` | Configurable via env; reset requires confirmation; ledger history archived. |
| Alerts | Server-side evaluation; in-app + optional browser notifications | No email/SMS/push service in v1. Auto-trade on alerts is explicitly out of scope. |
| Light theme | Off (dark default); optional Phase 6 | Not required for v1 acceptance. |
| Analytics / monitoring | Local Pino logs + `/metrics`; no third-party ad/analytics trackers | Add Sentry/OTel only if desired with secret/PII scrubbing. |

---

## Appendix A — Key acceptance walkthrough (manual smoke script)

Run this after Phase 5 and again before personal use in Demo Mode, then repeat against the licensed live provider during an open session and, if possible, a simulated close:

1. **Boot & honesty:** Start fresh; confirm Demo banner, first-run disclosure, Demo/Provider pill, and default watchlist (`SPY`, `QQQ`, `BTC-USD`). Search `SPY`; select it. Chart loads with warm-up-aware indicators and the "Intraday Active" preset (VWAP, EMA 9/21, Bollinger, Volume, RSI, MACD); quote header shows simulated price and "Demo"; status strip shows demo freshness.
2. **Live loop:** Watch for 10 seconds: quote flashes reasonably, forming candle moves, indicator values update at a readable cadence. Press `2` for 5m then `1` for 1m; press `G` to snap back to latest; use `]` to hop to `QQQ` and `[` back without reload. Wait for a 1m bar close: forecast cards refresh, as-of time and countdown change, cone re-anchors, and the READ block updates with matching numbers. Open the model card and confirm baseline/candidate metrics and sample size are populated.
3. **Projection & READ states:** Confirm each card shows probability, median, 80% range in % and price, model/version, as-of, and next update. Toggle "Show forecast on chart" and verify the cone disappears/appears. Trigger an abstain/insufficient fixture and confirm no numbers/cone appear and READ gives the reason. Confirm the READ copy button includes timestamp, model/version, and disclaimer.
4. **Indicators & drawings:** Add RSI (if not shown) and Bollinger Bands; adjust the Bollinger multiplier; reload; confirm layout, drawings, watchlist order, and selected symbol persist. Draw a trendline across two closes, switch 1m → 5m → 1m, confirm it still passes through the same timestamps/prices. Undo/redo; delete.
5. **Resilience:** Stop the server or block the socket: UI shows `Reconnecting`, keeps the last chart dimmed, then recovers and reconciles. Trigger a simulated gap in Demo Mode: confirm a resync notice and no duplicated or skipped final bars. Force an ML-service timeout: confirm baseline forecasts still arrive and are labeled.
6. **Market closed:** Advance Demo Mode to 16:00 ET on a regular day. Confirm the final candle finalizes, no new equity bars arrive, header shows `CLOSED` + next-open countdown, no tick flashes, Forecast tab shows the resume-after-open message with no stale cone, indicators say `final`, equity paper submit is disabled with `MARKET_CLOSED`, and BTC-USD in the watchlist continues updating. Advance to pre-open: confirm warm-up, next-open transition, indicators/VWAP reset, and first forecast only after the first finalized bar. Repeat for an early-close fixture and check the data badge reflects the provider's actual entitlement.
7. **Alerts (if built):** Create "SPY crosses 685.00" and a forecast P(up) ≥ threshold alert; confirm server-side evaluation fires once with cooldown, shows in the alert log, persists after reload, and does not fire in Replay or on stale data. Deny browser notification permission and confirm in-app delivery still works.
8. **Replay:** Press Replay; pick an earlier session at 1m; start. Confirm `REPLAY` badge, paused initial state, play/step/seek/speed controls, rule-triggered markers, and at least two event windows. Seek back and forth around an event; confirm indicators and forecast state return to identical values. Confirm no live ticks arrive while replaying.
9. **Replay what-if:** Open the 5m timeframe, pause, and step; verify warm-up indicators are never zero-filled. Run an underlying what-if from an event: entry is next bar open, fees/slippage shown, result labeled hypothetical. Confirm options what-if is disabled without license data.
10. **Paper:** Exit Replay; confirm live subscription resumes for SPY. Open Paper; buy a small quantity during RTH; confirm cash, position, fee, and equity update and reconcile after page reload/restart. Try insufficient cash and closed-market orders; confirm clear rejection states. Reset with confirmation.
11. **Polish & access:** Resize to 1024px and 1440px; run keyboard-only through search, watchlist hop, timeframe switch, Replay play/pause, alert create, and paper buy; check focus visibility and reduced-motion mode. Confirm server listens on `127.0.0.1`, footer/trust copy and data-status badges are visible throughout, and no vendor key appears in the built web bundle.
12. **Real provider check:** Configure the selected paid plan (e.g., Alpaca Algo Trader Plus); confirm Data & Licenses shows the correct entitlement, live ticks/candles flow during RTH with the "LIVE" badge, pre/post data appears only if entitled and toggled, and disconnecting the provider shows `STALE`, not `LIVE`/`CLOSED`.
