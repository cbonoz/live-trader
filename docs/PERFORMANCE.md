# Performance measurements (first pass)

Environment: Apple Silicon macOS (18 GB RAM), Bun 1.3.5, local loopback, Demo Mode simulator.
Reproduce: start the server (`bun run dev:server` or `bun run start` with the built web) then `BASE_URL=http://127.0.0.1:4310 bun run scripts/bench.ts`.

## REST latency (12 samples each, local loopback)

| Endpoint | p50 | p95 |
|---|---:|---:|
| `/healthz` | 0.13 ms | 10.06 ms (first-hit warm-up) |
| `/api/v1/status` | 0.08 ms | 0.52 ms |
| `/api/v1/quote/us_equity:SPY` | 0.16 ms | 0.67 ms |
| `/api/v1/bars/us_equity:SPY?interval=1m&limit=1000` | 0.76 ms | 2.06 ms |
| `/api/v1/forecast/us_equity:SPY?interval=1m` | 3.91 ms | 31.68 ms (on-demand bundle + READ) |
| `/api/v1/indicators/us_equity:SPY?interval=1m` | 5.64 ms | 9.41 ms |

Budgets in PROMPT.md §15 (first chart paint ≤ 1.5 s warm; sync APIs) are comfortably met on localhost; browser-side chart paint was verified manually and in Playwright (Demo boot renders quote/chart/forecast within ~1–2 s on a 1440×900 headless Chromium).

## WebSocket fan-out (10 concurrent clients, 8 s, same focused symbol + watchlist)

| Metric | Result |
|---|---:|
| Total frames delivered (all clients) | 1,180 |
| Quote frames delivered | 630 |
| Frames per client per second | 14.75 |
| Ping → heartbeat round trip p50 | 1.03 ms |
| Ping → heartbeat round trip p95 | 9.4 ms |
| Client heap delta during run | ~107 KB |

## Aggregator throughput (in-process, 50,000 trades in a simulated 60-second window)

| Metric | Result |
|---|---:|
| Trades processed | 50,000 |
| Elapsed | 8,057 ms |
| Sustained throughput | ~6,206 trades/sec |
| Required by brief (50,000 events/min) | ~833 events/sec |
| Events emitted | 50,000 |
| Final bar close == last trade | yes (687.89) |
| OHLCV invariants | pass |

The aggregator sustains ~7.4× the brief's 50k events/min stress target on this laptop, with bounded dedupe windows (4,000 entries) and no unbounded queues.

## Memory / soak

A 2-hour live soak was not run in this first pass. The demo tick simulator runs at 4 Hz per subscribed instrument; timers are `unref`'d so tests exit cleanly; WS frame history is not buffered per connection (only sequence counters); caches (indicator/forecast/technical) are bounded (forecast cache 600 entries, technicals cache 30 entries, replay cache 24 sessions). No unbounded per-tick arrays are created in the server path.

## Known deviations

- Replay indicator recomputation runs on the main thread in the browser (no Web Worker/checkpoint engine yet). For one session (≤390 1m bars) each update is a few milliseconds; this meets the functional determinism requirement but a Worker/checkpoint refactor is the next performance step for very long histories or 30× playback on slower hardware.
- Secondary panes in multi-chart mode refresh via REST at ~1 Hz rather than a multiplexed WS subscription (focused pane remains fully streaming); crosshair sync between panes is not implemented yet.
- Forecast bundle REST may recompute indicators on demand (p95 ~32 ms first call); the WS bar-close path already computes snapshots off the tick path and pushes them.
