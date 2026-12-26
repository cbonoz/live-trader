import { afterEach, describe, expect, test } from "bun:test";
import { closeContext, createApp, createContext, type AppContext } from "./app";
import { loadConfig } from "./config";

const contexts: Array<{ ctx: AppContext; stop: () => Promise<void> }> = [];

function testEnv(over: Record<string, string> = {}): Record<string, string> {
  return {
    HOST: "127.0.0.1",
    PORT: "4310",
    PGLITE_DIR: ":memory:",
    MARKET_DATA_PROVIDER: "demo",
    DEMO_SEED: "42",
    ...over,
  };
}

async function boot(over: Record<string, string> = {}) {
  const cfg = loadConfig(testEnv(over));
  const ctx = await createContext(cfg);
  const app = await createApp(ctx);
  const server = app.listen({ hostname: "127.0.0.1", port: 0 });
  // Elysia returns a Bun server-compatible object; resolve port defensively.
  const port = (server as any).port ?? (server as any).server?.port ?? (app as any).server?.port;
  const base = `http://127.0.0.1:${port}`;
  const stop = async () => {
    await closeContext(ctx).catch(() => {});
    try {
      await Promise.race([app.stop(), sleep(1500)]);
    } catch {
      // ignore
    }
  };
  contexts.push({ ctx, stop });
  return { cfg, ctx, app, base, port, stop };
}

async function api<T = any>(base: string, path: string, init?: RequestInit): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const json = (await res.json()) as T;
  return { status: res.status, json };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil<T>(fn: () => T | Promise<T>, timeoutMs = 5000, label = "condition"): Promise<T> {
  const start = Date.now();
  let last: unknown;
  while (Date.now() - start < timeoutMs) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${label}${last ? `: ${String(last)}` : ""}`);
}

afterEach(async () => {
  while (contexts.length) {
    const c = contexts.pop()!;
    await c.stop();
  }
});

describe("Demo Mode integration (REST + engine)", () => {
  test("boots with health/ready/status, default watchlist, bars, quote, indicators, forecast, technicals, models", async () => {
    const { base, ctx } = await boot();
    const health = await api(base, "/healthz");
    expect(health.status).toBe(200);
    expect(health.json.data.mode).toBe("demo");

    const ready = await api(base, "/readyz");
    expect(ready.status).toBe(200);
    expect(ready.json.data.ready).toBe(true);
    expect(ready.json.data.checks.db).toBe(true);

    const status = await api(base, "/api/v1/status");
    expect(status.json.data.mode).toBe("demo");
    expect(status.json.data.provider.providerId).toBe("demo");
    expect(status.json.data.provider.entitlement.realtime).toBe(false);

    // Default watchlist seeded from env
    const wls = await api(base, "/api/v1/watchlists");
    expect(wls.json.data[0].items).toEqual(["us_equity:SPY", "us_equity:QQQ", "crypto_spot:BTC-USD"]);

    const search = await api(base, "/api/v1/instruments/search?q=SP");
    expect(search.json.data[0].id).toBe("us_equity:SPY");
    const badSearch = await api(base, "/api/v1/instruments/search?q=x&limit=999");
    expect(badSearch.status).toBe(400);
    expect(badSearch.json.error.code).toBe("VALIDATION_ERROR");

    const bars = await api(base, "/api/v1/bars/us_equity:SPY?interval=1m&limit=200");
    expect(bars.status).toBe(200);
    expect(bars.json.data.length).toBe(200);
    for (const b of bars.json.data) {
      expect(b.l).toBeLessThanOrEqual(Math.min(b.o, b.c));
      expect(b.h).toBeGreaterThanOrEqual(Math.max(b.o, b.c));
      expect(b.v).toBeGreaterThanOrEqual(0);
    }
    const bars5 = await api(base, "/api/v1/bars/us_equity:SPY?interval=5m&limit=50");
    expect(bars5.json.data.length).toBeGreaterThan(20);

    const quote = await api(base, "/api/v1/quote/us_equity:SPY");
    expect(quote.json.data.quote.freshness).toBe("demo");
    expect(quote.json.data.session.phase).toBe("open");
    expect(quote.json.data.session.sessionLabel).toBe("RTH");

    const ind = await api(base, "/api/v1/indicators/us_equity:SPY?interval=1m");
    expect(ind.json.data.snapshot.values["rsi:14"].rsi).toBeGreaterThan(0);
    expect(ind.json.data.snapshot.latest.length).toBeGreaterThan(20);
    expect(ind.json.data.technicals.lines.length).toBeGreaterThanOrEqual(3);
    expect(ind.json.data.technicals.lines.map((l: any) => l.text).join(" ")).not.toMatch(/\b(buy|sell|strong buy)\b/i);

    const fc = await api(base, "/api/v1/forecast/us_equity:SPY?interval=1m");
    expect(fc.status).toBe(200);
    const bundle = fc.json.data;
    expect(bundle.horizonSet).toEqual([5, 15, 30]);
    expect(bundle.forecasts.length).toBe(3);
    expect(bundle.forecasts.every((f: any) => f.status === "ok" || f.status === "abstain" || f.status === "insufficient_data")).toBe(true);
    expect(bundle.forecasts[0].modelVersion).toBe("baseline_drift_vol.v1:us_equity:1m");
    expect(bundle.read).toContain("Not investment advice.");
    expect(bundle.read.startsWith("Demo data.")).toBe(true);
    // Forecast persisted in DB (versioned forecast)
    const fc5 = await api(base, "/api/v1/forecast/us_equity:SPY?interval=5m");
    expect(fc5.json.data.forecasts.map((f: any) => f.horizonMinutes)).toEqual([15, 30, 60]);

    const models = await api(base, "/api/v1/scorecards");
    expect(models.json.data.models.length).toBe(4);
    const card = await api(base, `/api/v1/models/${encodeURIComponent("baseline_drift_vol.v1:us_equity:1m")}`);
    expect(card.json.data.modelKey).toBe("baseline_drift_vol");
    expect(card.json.data.limitations.length).toBeGreaterThan(0);

    // Crypto instrument works 24/7 in demo
    const btc = await api(base, "/api/v1/quote/crypto_spot:BTC-USD");
    expect(btc.json.data.session.phase).toBe("24/7");
    expect(btc.json.data.quote.last).toBeGreaterThan(1000);

    // Unknown instrument -> 404 envelope
    const missing = await api(base, "/api/v1/quote/us_equity:ZZZZ");
    expect(missing.status).toBe(404);
    expect(missing.json.error.code).toBe("INSTRUMENT_NOT_FOUND");
    expect(typeof missing.json.error.requestId).toBe("string");
  });

  test("metrics + demo clock + security headers + WS origin rejection", async () => {
    const { base } = await boot();
    const metrics = await fetch(`${base}/metrics`);
    expect(metrics.status).toBe(200);
    expect(await metrics.text()).toContain("livetrader_ws_connections 0");
    const clock = await api(base, "/api/v1/demo/clock");
    expect(clock.json.data.label).toContain("Virtual Demo");
    const h = await fetch(`${base}/healthz`);
    expect(h.headers.get("x-content-type-options")).toBe("nosniff");
    expect(h.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(h.headers.get("x-frame-options")).toBe("DENY");
    const evil = await fetch(`${base}/ws`, { headers: { Origin: "https://evil.example" } });
    expect(evil.status).toBe(403);
    const evilJson = (await evil.json()) as any;
    expect(evilJson.error.code).toBe("FORBIDDEN_ORIGIN");
  });
});

describe("WebSocket protocol v1", () => {
  test("hello → subscribe → live frames → interval switch → watchlist batch → malformed frames rejected", async () => {
    const { base, port } = await boot();
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const frames: any[] = [];
    ws.onmessage = (ev) => {
      const data = JSON.parse(String(ev.data));
      for (const f of Array.isArray(data) ? data : [data]) frames.push(f);
    };
    await new Promise<void>((resolve, reject) => {
      ws.onopen = () => resolve();
      ws.onerror = () => reject(new Error("ws open failed"));
    });
    await waitUntil(() => frames.find((f) => f.type === "hello"), 4000, "hello");
    expect(frames[0].v).toBe(1);
    expect(frames[0].data.protocol).toBe(1);
    expect(frames[0].data.heartbeatMs).toBe(10000);

    ws.send(JSON.stringify({ v: 1, type: "set_watchlist", id: "w1", instrumentIds: ["us_equity:SPY", "crypto_spot:BTC-USD"] }));
    await waitUntil(() => frames.find((f) => f.type === "watchlist_quotes" && f.data.quotes.length === 2), 4000, "watchlist_quotes");
    const wq = frames.filter((f) => f.type === "watchlist_quotes").pop();
    expect(wq.data.quotes.map((q: any) => q.instrumentId).sort()).toEqual(["crypto_spot:BTC-USD", "us_equity:SPY"]);
    for (const q of wq.data.quotes) {
      expect(q.freshness).toBe("demo");
      expect(q.sessionLabel).toBe(q.instrumentId.startsWith("crypto_spot:") ? "24/7" : "RTH");
      expect(typeof q.changePct).toBe("number");
    }

    ws.send(JSON.stringify({ v: 1, type: "subscribe", id: "req-1", instrumentId: "us_equity:SPY", interval: "1m", channels: ["quote", "bars", "indicators", "forecast"] }));
    await waitUntil(() => frames.find((f) => f.type === "subscribed" && f.id === "req-1"), 4000, "subscribed");
    await waitUntil(() => frames.find((f) => f.type === "quote" && f.data.instrumentId === "us_equity:SPY"), 4000, "initial quote");
    await waitUntil(() => frames.find((f) => f.type === "indicators"), 6000, "indicators");
    await waitUntil(() => frames.find((f) => f.type === "forecast" && f.data.interval === "1m"), 6000, "forecast");
    await waitUntil(() => frames.find((f) => f.type === "session"), 4000, "session");
    await waitUntil(() => frames.find((f) => f.type === "bar_update"), 4000, "bar_update");
    const barFrame = frames.find((f) => f.type === "bar_update" && f.data.interval === "1m");
    expect(barFrame.data.bar.isClosed).toBe(false);
    // Live quote updates arrive (demo 4Hz) and seq increases per instrument
    await waitUntil(() => frames.filter((f) => f.type === "quote" && f.data.instrumentId === "us_equity:SPY").length >= 3, 5000, "live quotes");
    const quoteSeqs = frames.filter((f) => f.type === "quote" && f.data.instrumentId === "us_equity:SPY").map((f) => f.seq);
    for (let i = 1; i < quoteSeqs.length; i++) expect(quoteSeqs[i]).toBeGreaterThan(quoteSeqs[i - 1]);

    // Interval switch returns indicators + forecasts for 5m on same subscription
    frames.length = 0;
    ws.send(JSON.stringify({ v: 1, type: "set_interval", id: "req-2", interval: "5m" }));
    await waitUntil(() => frames.find((f) => f.type === "indicators" && f.data.instrumentId === "us_equity:SPY"), 6000, "indicators after interval switch");
    await waitUntil(() => frames.find((f) => f.type === "forecast" && f.data.interval === "5m"), 6000, "5m forecast after interval switch");
    const bar5 = await waitUntil(() => frames.find((f) => f.type === "bar_update" && f.data.interval === "5m"), 5000, "5m bar update");
    expect(bar5.data.bar.interval).toBe("5m");

    // Subscribe replaces focus atomically (only QQQ bar updates after switch)
    ws.send(JSON.stringify({ v: 1, type: "subscribe", id: "req-3", instrumentId: "us_equity:QQQ", interval: "1m", channels: ["quote", "bars", "indicators", "forecast"] }));
    await waitUntil(() => frames.find((f) => f.type === "subscribed" && f.id === "req-3"), 4000, "subscribed QQQ");
    await sleep(400);
    frames.length = 0;
    await sleep(900);
    const spyQuoteAfterSwitch = frames.filter((f) => f.type === "quote" && f.data.instrumentId === "us_equity:SPY");
    const qqqQuoteAfterSwitch = frames.filter((f) => f.type === "quote" && f.data.instrumentId === "us_equity:QQQ");
    expect(spyQuoteAfterSwitch.length).toBe(0);
    expect(qqqQuoteAfterSwitch.length).toBeGreaterThan(0);

    // Malformed / unknown frames -> error frame, connection stays open
    frames.length = 0;
    ws.send("not json");
    await waitUntil(() => frames.find((f) => f.type === "error" && f.data.code === "INVALID_JSON"), 2000, "invalid json error");
    frames.length = 0;
    ws.send(JSON.stringify({ v: 1, type: "place_order", instrumentId: "us_equity:SPY" }));
    await waitUntil(() => frames.find((f) => f.type === "error" && f.data.code === "INVALID_MESSAGE"), 2000, "invalid message error");
    frames.length = 0;
    ws.send(JSON.stringify({ v: 1, type: "subscribe", id: "bad", instrumentId: "us_equity:NOPE", interval: "1m", channels: ["quote"] }));
    await waitUntil(() => frames.find((f) => f.type === "error" && f.data.code === "INSTRUMENT_NOT_FOUND"), 3000, "unknown instrument error");
    expect(ws.readyState).toBe(1);
    ws.close();
  });
});
