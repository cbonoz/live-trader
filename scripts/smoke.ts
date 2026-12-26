#!/usr/bin/env bun
/**
 * Dependency-free smoke test against a running LiveTrader server.
 * Usage: BASE_URL=http://127.0.0.1:4310 bun run scripts/smoke.ts
 */
const base = (process.env.BASE_URL ?? "http://127.0.0.1:4310").replace(/\/$/, "");
const timeout = (ms: number) => AbortSignal.timeout(ms);
let failures = 0;

function check(name: string, cond: boolean, detail?: unknown) {
  if (cond) {
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.error(`  ✗ ${name}${detail !== undefined ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail).slice(0, 300)}` : ""}`);
  }
}

async function getJson(path: string): Promise<{ status: number; json: any }> {
  const res = await fetch(`${base}${path}`, { signal: timeout(6000) });
  return { status: res.status, json: await res.json().catch(() => null) };
}

console.log(`Smoke testing ${base}`);
const health = await getJson("/healthz");
check("healthz 200", health.status === 200);
// Live providers authenticate their WebSocket asynchronously right after boot, so readiness may briefly be 503.
let ready = await getJson("/readyz");
for (let i = 0; i < 20 && !(ready.status === 200 && ready.json?.data?.ready === true); i++) {
  await new Promise((r) => setTimeout(r, 500));
  ready = await getJson("/readyz");
}
check("readyz ready", ready.status === 200 && ready.json?.data?.ready === true, ready.json);
const status = await getJson("/api/v1/status");
check("status envelope with provider", Boolean(status.json?.data?.provider?.providerId), status.json);
const provider = status.json.data.provider;
check("provider has honest feed label & entitlement", typeof provider.feedLabel === "string" && Boolean(provider.entitlement?.feedLabel));
const sym = status.json.data.defaultInstrument ?? "us_equity:SPY";
const enc = encodeURIComponent(sym);
const bars = await getJson(`/api/v1/bars/${enc}?interval=1m&limit=30`);
check("bars endpoint returns bars", bars.status === 200 && Array.isArray(bars.json?.data) && bars.json.data.length > 0);
if (Array.isArray(bars.json?.data)) {
  const bad = bars.json.data.find((b: any) => !(b.l <= Math.min(b.o, b.c) && b.h >= Math.max(b.o, b.c) && b.v >= 0));
  check("bars satisfy OHLCV invariants", !bad, bad);
}
const quote = await getJson(`/api/v1/quote/${enc}`);
check("quote endpoint", quote.status === 200 && typeof quote.json?.data?.quote?.last === "number");
const fc = await getJson(`/api/v1/forecast/${enc}?interval=1m`);
check("forecast bundle has READ disclaimer", fc.status === 200 && typeof fc.json?.data?.read === "string" && fc.json.data.read.includes("Not investment advice."));
const removedPaper = await getJson("/api/v1/paper/account");
check("paper-trading endpoints are absent (analysis-only app)", removedPaper.status === 404);
const licenses = await getJson("/api/v1/scorecards");
check("model registry has baseline cards", licenses.status === 200 && Array.isArray(licenses.json?.data?.models) && licenses.json.data.models.length >= 4);

// WebSocket handshake + snapshot smoke
const wsUrl = base.replace(/^http/, "ws") + "/ws";
const wsResult = await new Promise<{ ok: boolean; detail?: string }>((resolve) => {
  let done = false;
  const finish = (ok: boolean, detail?: string) => {
    if (done) return;
    done = true;
    try {
      ws.close();
    } catch {
      // ignore
    }
    resolve({ ok, detail });
  };
  const ws = new WebSocket(wsUrl);
  const timer = setTimeout(() => finish(false, "timeout waiting for frames"), 8000);
  const seen = new Set<string>();
  ws.onopen = () => {
    ws.send(JSON.stringify({ v: 1, type: "set_watchlist", id: "smoke-wl", instrumentIds: status.json.data.defaultWatchlist ?? [sym] }));
    ws.send(JSON.stringify({ v: 1, type: "subscribe", id: "smoke-sub", instrumentId: sym, interval: "1m", channels: ["quote", "bars", "indicators", "forecast"] }));
  };
  ws.onmessage = (ev) => {
    try {
      const frame = JSON.parse(String(ev.data));
      seen.add(frame.type);
      if (seen.has("hello") && seen.has("subscribed") && seen.has("quote") && seen.has("indicators") && seen.has("forecast") && seen.has("watchlist_quotes")) {
        clearTimeout(timer);
        finish(true);
      }
    } catch {
      clearTimeout(timer);
      finish(false, "invalid JSON frame");
    }
  };
  ws.onerror = () => finish(false, "websocket error");
  ws.onclose = () => finish(false, `closed early; seen=${[...seen].join(",")}`);
});
check("WS hello/subscribe/quote/indicators/forecast/watchlist_quotes", wsResult.ok, wsResult.detail);

if (failures) {
  console.error(`\n${failures} smoke check(s) failed`);
  process.exit(1);
}
console.log("\nAll smoke checks passed.");

export {};
