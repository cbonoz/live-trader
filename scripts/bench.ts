#!/usr/bin/env bun
/**
 * Lightweight local performance check.
 * 1) REST latency percentiles against a running server (BASE_URL, default http://127.0.0.1:4310).
 * 2) 10 concurrent WebSocket clients subscribed to the same symbol for 8s: frame counts and ping round-trip latency.
 * 3) In-process aggregator throughput: 50,000 trades in one session minute (burstier than SPY tape), measuring elapsed time and invariants.
 * Usage: BASE_URL=http://127.0.0.1:4310 bun run scripts/bench.ts
 */
import { BarAggregator } from "../apps/server/src/aggregation/aggregator";
import { zonedTimeToUtc } from "../apps/server/src/calendar/marketCalendar";

const base = (process.env.BASE_URL ?? "http://127.0.0.1:4310").replace(/\/$/, "");
const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]! : NaN);
const round = (n: number) => Math.round(n * 100) / 100;

async function benchRest() {
  const endpoints = [
    "/healthz",
    "/api/v1/status",
    "/api/v1/quote/us_equity:SPY",
    "/api/v1/bars/us_equity:SPY?interval=1m&limit=1000",
    "/api/v1/forecast/us_equity:SPY?interval=1m",
    "/api/v1/indicators/us_equity:SPY?interval=1m",
  ];
  const results: Record<string, { p50: number; p95: number; p99: number; n: number }> = {};
  for (const path of endpoints) {
    const times: number[] = [];
    let ok = 0;
    for (let i = 0; i < 12; i++) {
      const t0 = performance.now();
      const res = await fetch(base + path, { signal: AbortSignal.timeout(8000) });
      await res.arrayBuffer();
      times.push(performance.now() - t0);
      if (res.ok) ok++;
    }
    times.sort((a, b) => a - b);
    results[path] = { p50: round(pct(times, 0.5)), p95: round(pct(times, 0.95)), p99: round(pct(times, 0.99)), n: ok };
  }
  return results;
}

async function benchWs() {
  const wsUrl = base.replace(/^http/, "ws") + "/ws";
  const clients = 10;
  const durationMs = 8000;
  const symbol = "us_equity:SPY";
  let totalFrames = 0;
  let quoteFrames = 0;
  const pingRtts: number[] = [];
  const memBefore = process.memoryUsage().heapUsed;
  const sockets: WebSocket[] = [];
  await Promise.all(
    Array.from({ length: clients }, (_, idx) => {
      return new Promise<void>((resolve) => {
        const ws = new WebSocket(wsUrl);
        sockets.push(ws);
        const socketStart = Date.now();
        ws.onopen = () => {
          ws.send(JSON.stringify({ v: 1, type: "set_watchlist", id: "wl", instrumentIds: ["us_equity:SPY", "us_equity:QQQ", "crypto_spot:BTC-USD"] }));
          ws.send(JSON.stringify({ v: 1, type: "subscribe", id: "sub", instrumentId: symbol, interval: "1m", channels: ["quote", "bars", "indicators", "forecast"] }));
          const timer = setInterval(() => {
            if (Date.now() - socketStart > durationMs) {
              clearInterval(timer);
              resolve();
              return;
            }
            (ws as unknown as { __pingAt?: number }).__pingAt = performance.now();
            ws.send(JSON.stringify({ v: 1, type: "ping", id: `p-${idx}` }));
          }, 1000);
        };
        ws.onmessage = (ev) => {
          const frame = JSON.parse(String(ev.data));
          totalFrames++;
          if (frame.type === "quote") quoteFrames++;
          if (frame.type === "heartbeat" && (ws as unknown as { __pingAt?: number }).__pingAt) {
            pingRtts.push(performance.now() - (ws as unknown as { __pingAt?: number }).__pingAt!);
            (ws as unknown as { __pingAt?: number }).__pingAt = undefined;
          }
        };
        ws.onerror = () => resolve();
      });
    }),
  );
  for (const ws of sockets) {
    try {
      ws.close();
    } catch {
      // ignore
    }
  }
  pingRtts.sort((a, b) => a - b);
  const memAfter = process.memoryUsage().heapUsed;
  return {
    clients,
    durationMs,
    totalFrames,
    quoteFrames,
    framesPerClientPerSec: round(totalFrames / clients / (durationMs / 1000)),
    pingRttP50Ms: round(pct(pingRtts, 0.5)),
    pingRttP95Ms: round(pct(pingRtts, 0.95)),
    pingSamples: pingRtts.length,
    clientHeapDeltaBytes: memAfter - memBefore,
  };
}

function benchAggregator() {
  const t0 = zonedTimeToUtc("2026-12-23", "10:00", "America/New_York");
  const agg = new BarAggregator({ instrumentId: "us_equity:SPY", assetClass: "us_equity", timezone: "America/New_York" });
  const trades = 50_000;
  const windowMs = 60_000;
  const start = performance.now();
  let events = 0;
  let price = 690;
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 0xffffffff;
  };
  for (let i = 0; i < trades; i++) {
    const ts = t0 + Math.floor((i / trades) * (windowMs - 1));
    price = Math.max(1, price + (rnd() - 0.5) * 0.02);
    const evs = agg.onTrade({ instrumentId: "us_equity:SPY", ts, price: Math.round(price * 100) / 100, size: Math.round(1 + rnd() * 300), id: `b-${i}` });
    events += evs.length;
  }
  const elapsed = performance.now() - start;
  const bars = agg.getBars("1m");
  return {
    trades,
    simulatedWindowSec: 60,
    elapsedMs: round(elapsed),
    tradesPerSecProcessed: Math.round(trades / (elapsed / 1000)),
    eventsEmitted: events,
    barsProduced: bars.length,
    totalVolume: bars.reduce((a, b) => a + b.v, 0),
    finalClose: bars[bars.length - 1]?.c,
    lastTradePrice: Math.round(price * 100) / 100,
    invariantsOk: bars.every((b) => b.l <= Math.min(b.o, b.c) && b.h >= Math.max(b.o, b.c) && b.v >= 0),
  };
}

const rest = await benchRest();
console.log("REST latency (ms):");
console.table(rest);
const ws = await benchWs();
console.log("WebSocket fan-out (10 concurrent clients):");
console.log(ws);
const aggRes = benchAggregator();
console.log("Aggregator throughput (50,000 trades / simulated 60s window):");
console.log(aggRes);
