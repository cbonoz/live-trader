import { afterEach, describe, expect, test } from "bun:test";
import { closeContext, createApp, createContext, type AppContext } from "./app";
import { loadConfig } from "./config";
import { zonedTimeToUtc } from "./calendar/marketCalendar";

const contexts: Array<() => Promise<void>> = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitUntil<T>(fn: () => T | Promise<T>, timeoutMs = 6000, label = "condition"): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const v = await Promise.resolve(fn()).catch(() => null as T | null);
    if (v) return v;
    await sleep(60);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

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
  app.listen({ hostname: "127.0.0.1", port: 0 });
  const port = (app as any).server?.port ?? (app as any).server?.port;
  const base = `http://127.0.0.1:${port}`;
  const stop = async () => {
    await closeContext(ctx).catch(() => {});
    try {
      await Promise.race([app.stop(), sleep(1200)]);
    } catch {
      // ignore
    }
  };
  contexts.push(stop);
  return { cfg, ctx, app, base, port, stop };
}

async function api<T = any>(base: string, path: string, init?: RequestInit): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${path}`, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const json = (await res.json()) as T;
  return { status: res.status, json };
}

afterEach(async () => {
  while (contexts.length) await contexts.pop()!();
});

describe("closed market behavior (analysis-only app)", () => {
  test("equity quotes stay frozen with CLOSED states, crypto keeps streaming, forecasts abstain honestly, and no order endpoints exist", async () => {
    const { base } = await boot({ DEMO_SCENARIO: "closed" });
    const spySession = (await api(base, "/api/v1/session/us_equity:SPY")).json.data;
    expect(spySession.phase).toBe("closed");
    expect(spySession.sessionLabel).toBe("CLOSED");
    expect(spySession.marketStatus).toBe("closed");
    expect(spySession.nextOpen).toBe(zonedTimeToUtc("2026-12-24", "09:30", "America/New_York"));
    const spyQuote1 = (await api(base, "/api/v1/quote/us_equity:SPY")).json.data.quote;
    const btcQuote1 = (await api(base, "/api/v1/quote/crypto_spot:BTC-USD")).json.data;
    expect(btcQuote1.session.phase).toBe("24/7");
    await sleep(900);
    const spyQuote2 = (await api(base, "/api/v1/quote/us_equity:SPY")).json.data.quote;
    const btcQuote2 = (await api(base, "/api/v1/quote/crypto_spot:BTC-USD")).json.data.quote;
    expect(spyQuote2.ts).toBe(spyQuote1.ts);
    expect(spyQuote2.last).toBe(spyQuote1.last);
    expect(btcQuote2.ts).toBeGreaterThan(btcQuote1.quote.ts);

    // Forecast closed states — no numbers, no ok forecasts, honest READ
    const fc = (await api(base, "/api/v1/forecast/us_equity:SPY?interval=1m")).json.data;
    expect(fc.forecasts.length).toBe(3);
    for (const f of fc.forecasts) {
      expect(f.status).toBe("abstain");
      expect(f.reason).toBe("market_closed");
      expect(f.directionProbUp).toBeNull();
      expect(f.quantiles).toBeNull();
      expect(f.anchorPrice).toBeNull();
    }
    expect(fc.read).toContain("Market closed — forecasts resume after the open once the first 1m bar finalizes.");
    expect(fc.read).toContain("Not investment advice.");
    expect(fc.nextUpdateAt).toBeNull();
    // Crypto forecasts continue 24/7 while equity forecasts abstain on the closed market.
    const btcFc = (await api(base, "/api/v1/forecast/crypto_spot:BTC-USD?interval=1m")).json.data;
    expect(btcFc.forecasts.every((f: any) => f.status === "ok")).toBe(true);
    expect(btcFc.session.phase).toBe("24/7");

    // Session indicators are finalized while the market is closed.
    expect((await api(base, "/api/v1/indicators/us_equity:SPY?interval=1m")).json.data.snapshot.finalized).toBe(true);

    // Paper trading has been removed: no order, account, fill, or ledger endpoints exist (and no broker endpoints).
    for (const path of ["/api/v1/paper/account", "/api/v1/paper/orders", "/api/v1/paper/fills", "/api/v1/paper/ledger", "/api/v1/paper/broker/orders"]) {
      const res = await api(base, path);
      expect(res.status).toBe(404);
    }
    const postOrder = await api(base, "/api/v1/paper/orders", { method: "POST", body: JSON.stringify({ instrumentId: "us_equity:SPY", side: "buy", qty: "1", idempotencyKey: "no-paper-orders-1" }) });
    expect(postOrder.status).toBe(404);
  });
});

describe("server-side alerts", () => {
  test("alert CRUD, validation, pct_move trigger + dedupe, bar-close alerts (RSI/volume) and forecast alert", async () => {
    // Start one minute before a bar close so bar-close alerts fire within ~2s of wall clock.
    const { base } = await boot({ DEMO_VIRTUAL_START: "2026-12-23T10:30:58-05:00" });
    const invalid = await api(base, "/api/v1/alerts", { method: "POST", body: JSON.stringify({ instrumentId: "us_equity:SPY", kind: "rsi", params: { period: 7, operator: "above", threshold: 70 } }) });
    expect(invalid.status).toBe(400);
    expect(invalid.json.error.code).toBe("ALERT_INVALID");

    const pctAlert = await api(base, "/api/v1/alerts", {
      method: "POST",
      body: JSON.stringify({ instrumentId: "us_equity:SPY", kind: "pct_move", params: { thresholdPct: 0.0001 }, oneShot: true, cooldownSec: 60 }),
    });
    expect(pctAlert.status).toBe(201);
    const pctId = pctAlert.json.data.id;
    expect(pctAlert.json.data.ruleText).toContain("SPY % change reaches");
    const ev1 = await waitUntil(async () => {
      const evs = (await api(base, "/api/v1/alerts/events")).json.data as any[];
      return evs.find((e) => e.alertId === pctId) ?? null;
    }, 4000, "pct_move alert event");
    expect(ev1.message).toContain("Observation only, not an order");
    expect(ev1.context.source).toBe("demo");
    const alertsAfter = (await api(base, "/api/v1/alerts")).json.data as any[];
    expect(alertsAfter.find((a) => a.id === pctId).status).toBe("triggered");
    // No duplicates after more ticks
    await sleep(700);
    const pctEvents = ((await api(base, "/api/v1/alerts/events")).json.data as any[]).filter((e) => e.alertId === pctId);
    expect(pctEvents.length).toBe(1);

    // Bar-close alerts: RSI > 0 and volume spike >= 0.01x (both guaranteed at demo values)
    const rsiAlert = await api(base, "/api/v1/alerts", { method: "POST", body: JSON.stringify({ instrumentId: "us_equity:SPY", kind: "rsi", params: { period: 14, operator: "above", threshold: 0.5 }, oneShot: true }) });
    expect(rsiAlert.status).toBe(201);
    const volAlert = await api(base, "/api/v1/alerts", { method: "POST", body: JSON.stringify({ instrumentId: "us_equity:SPY", kind: "volume_spike", params: { multiple: 0.01, period: 20 }, oneShot: true }) });
    expect(volAlert.status).toBe(201);
    const fcAlert = await api(base, "/api/v1/alerts", { method: "POST", body: JSON.stringify({ instrumentId: "us_equity:SPY", kind: "forecast_prob", params: { interval: "1m", horizonMinutes: 5, operator: "gte", threshold: 0 }, oneShot: false, cooldownSec: 60 }) });
    expect(fcAlert.status).toBe(201);
    const rsiId = rsiAlert.json.data.id;
    const volId = volAlert.json.data.id;
    const fcId = fcAlert.json.data.id;
    await waitUntil(async () => {
      const evs = (await api(base, "/api/v1/alerts/events?limit=100")).json.data as any[];
      return evs.some((e) => e.alertId === rsiId) && evs.some((e) => e.alertId === volId) && evs.some((e) => e.alertId === fcId);
    }, 8000, "bar-close + forecast alert events");
    const allEvents = (await api(base, "/api/v1/alerts/events?limit=100")).json.data as any[];
    const rsiEv = allEvents.find((e) => e.alertId === rsiId);
    expect(rsiEv.context.rsi).toBeGreaterThan(0.5);
    expect(rsiEv.message).toContain("RSI(14)");
    const volEv = allEvents.find((e) => e.alertId === volId);
    expect(volEv.context.volume).toBeGreaterThan(0);
    const fcEv = allEvents.find((e) => e.alertId === fcId);
    expect(fcEv.context.kind).toBe("forecast_prob");
    expect(fcEv.context.modelVersion).toContain("baseline_drift_vol");

    // Pause + delete
    const paused = await api(base, `/api/v1/alerts/${fcId}`, { method: "PATCH", body: JSON.stringify({ status: "paused" }) });
    expect(paused.json.data.status).toBe("paused");
    const del = await api(base, `/api/v1/alerts/${fcId}`, { method: "DELETE" });
    expect(del.json.data.deleted).toBe(true);
    expect(((await api(base, "/api/v1/alerts")).json.data as any[]).some((a) => a.id === fcId)).toBe(false);
  });
});

describe("Chart Recap (replay) and what-if", () => {
  test("availability, deterministic recap, point-in-time forecasts, events, and no-lookahead what-if", async () => {
    const { base, ctx } = await boot();
    const avail = (await api(base, "/api/v1/recap/us_equity:SPY/availability")).json.data;
    expect(avail.defaultDate).toBe("2026-12-22");
    expect(avail.dates.some((d: any) => d.date === "2026-12-22" && d.available)).toBe(true);
    expect(avail.dates.some((d: any) => d.date === "2026-12-25" && !d.available)).toBe(false); // not in last 10 trading days list

    const r1 = (await api(base, "/api/v1/recap/us_equity:SPY?date=2026-12-22&interval=1m")).json.data;
    expect(r1.available).toBe(true);
    expect(r1.bars.length).toBe(390);
    expect(r1.warmupBars.length).toBe(500);
    expect(r1.timezone).toBe("America/New_York");
    expect(r1.optionChainAvailable).toBe(false);
    expect(r1.dataSource).toBe("demo");
    expect(r1.pointInTimeNote).toContain("walk-forward");
    expect(r1.forecasts.length).toBeGreaterThan(800);
    expect(r1.events.length).toBeGreaterThan(5);
    for (const f of r1.forecasts) {
      expect(f.status).toBe("ok");
      expect(f.asOf - f.horizonMinutes * 60_000).toBeGreaterThanOrEqual(r1.bars[0].t + 60_000);
    }
    for (const e of r1.events) {
      expect(e.ts).toBeGreaterThanOrEqual(r1.bars[0].t + 60_000);
      expect(e.ts).toBeLessThanOrEqual(r1.bars[r1.bars.length - 1].t + 60_000);
      expect(e.ruleText).not.toMatch(/\b(buy|sell|strong buy)\b/i);
    }
    // Deterministic across repeated calls
    const r2 = (await api(base, "/api/v1/recap/us_equity:SPY?date=2026-12-22&interval=1m")).json.data;
    expect(r2.forecasts.map((f: any) => f.id)).toEqual(r1.forecasts.map((f: any) => f.id));
    expect(r2.events.map((e: any) => e.id)).toEqual(r1.events.map((e: any) => e.id));

    // 5m replay + opening range events
    const r5 = (await api(base, "/api/v1/recap/us_equity:SPY?date=2026-12-22&interval=5m")).json.data;
    expect(r5.bars.length).toBe(78);
    expect(r5.bars[0].t).toBe(zonedTimeToUtc("2026-12-22", "09:30", "America/New_York"));
    expect(r5.bars.every((b: any) => b.interval === "5m")).toBe(true);

    // What-if: entry at next bar open + slippage, never signal close; fees & labels
    const ev = r1.events.find((e: any) => e.ruleId === "close_cross_vwap_above") ?? r1.events[10];
    const sigIdx = r1.bars.findIndex((b: any) => b.t + 60_000 === ev.ts);
    expect(sigIdx).toBeGreaterThanOrEqual(0);
    const nextBar = r1.bars[sigIdx + 1];
    const wi = await api(base, "/api/v1/recap/what-if", {
      method: "POST",
      body: JSON.stringify({ instrumentId: "us_equity:SPY", date: "2026-12-22", interval: "1m", ruleId: ev.ruleId, eventTs: ev.ts, direction: "long", sizeType: "dollars", size: 1000, exitRule: { type: "bars", bars: 5 }, slippageBps: 2, feeBps: 1, commissionPerTrade: 0.5 }),
    });
    expect(wi.status).toBe(200);
    const res = wi.json.data;
    expect(res.hypothetical).toBe(true);
    expect(res.optionsAvailable).toBe(false);
    expect(res.optionsNote).toContain("never synthesized");
    expect(res.entryTs).toBe(nextBar.t);
    expect(res.entryPrice).toBeCloseTo(nextBar.o * (1 + 2 / 10000), 8);
    expect(res.entryPrice).not.toBeCloseTo(ev.price, 2);
    expect(res.exitTs).toBe(r1.bars[sigIdx + 5].t);
    expect(res.barsHeld).toBe(5);
    expect(res.fees).toBeCloseTo(1 + (1 / 10000) * (res.entryNotional + res.exitNotional), 6);
    expect(res.netPnl).toBeCloseTo(res.grossPnl - res.fees, 6);
    expect(res.notes.join(" ")).toContain("Hindsight simulation, not a track record");
    expect(res.notes.join(" ")).toContain("next bar's open");

    const wiTarget = await api(base, "/api/v1/recap/what-if", {
      method: "POST",
      body: JSON.stringify({ instrumentId: "us_equity:SPY", date: "2026-12-22", interval: "1m", ruleId: ev.ruleId, eventTs: ev.ts, direction: "short", sizeType: "shares", size: 10, exitRule: { type: "target_stop", targetAtr: 1.5, stopAtr: 1, maxBars: 30 } }),
    });
    expect(wiTarget.status).toBe(200);
    expect(wiTarget.json.data.notes.join(" ")).toContain("stop-first");
    expect(wiTarget.json.data.qty).toBe(10);
    // direction sign: short profits when exit price lower than entry
    expect(Math.sign(wiTarget.json.data.grossPnl)).toBe(Math.sign(wiTarget.json.data.entryPrice - wiTarget.json.data.exitPrice));

    // Invalid date gets a clear reason and suggestion
    const badDate = await api(base, "/api/v1/recap/us_equity:SPY?date=2026-12-25&interval=1m");
    expect(badDate.status).toBe(400);
    expect(badDate.json.error.code).toBe("UNAVAILABLE_DATE");
    expect(badDate.json.error.message).toContain("Holiday");
    expect(badDate.json.error.message).toContain("2026-12-24");

  }, 30_000);
});

describe("outcome grading and scorecard", () => {
  test("graded outcomes accumulate after horizon completes and scorecard reports honest metrics", async () => {
    const { base } = await boot({ DEMO_VIRTUAL_START: "2026-12-23T10:30:35-05:00", DEMO_VIRTUAL_SPEED: "60" });
    const sc = await waitUntil(async () => {
      const r = await api(base, `/api/v1/scorecards?modelVersion=${encodeURIComponent("baseline_drift_vol.v1:us_equity:1m")}`);
      return r.json.data.scorecard.sampleSize > 0 ? r.json.data.scorecard : null;
    }, 15000, "graded forecast outcomes");
    expect(sc.sampleSize).toBeGreaterThan(0);
    expect(sc.brierScore).toBeGreaterThanOrEqual(0);
    expect(sc.brierScore).toBeLessThanOrEqual(1);
    expect(sc.intervalCoverage).toBeGreaterThanOrEqual(0);
    expect(sc.intervalCoverage).toBeLessThanOrEqual(1);
    expect(sc.pinballLoss).toBeGreaterThanOrEqual(0);
    expect(sc.directionAccuracy).toBeGreaterThanOrEqual(0);
    expect(sc.directionAccuracy).toBeLessThanOrEqual(1);
    expect(sc.calibration.length).toBeGreaterThan(0);
    expect(sc.lastUpdate).not.toBeNull();
  }, 20_000);
});


describe("ML sidecar mode & baseline fallback", () => {
  test("forecast_model_mode=ml_if_champion falls back to in-server baseline when the sidecar is unreachable; UI model line marks fallback", async () => {
    const { base } = await boot({ FORECAST_MODEL_MODE: "ml_if_champion", ML_SERVICE_URL: "http://127.0.0.1:9", ML_TIMEOUT_MS: "100" });
    const fc = (await api(base, "/api/v1/forecast/us_equity:SPY?interval=1m")).json.data;
    expect(fc.forecasts.length).toBe(3);
    for (const f of fc.forecasts) {
      expect(f.status).toBe("ok");
      expect(f.modelKey).toBe("baseline_drift_vol");
      expect(f.modelVersion).toContain("baseline_drift_vol.v1:us_equity:1m");
      expect(f.fallback).toBe(true);
      expect(f.directionProbUp).toBeGreaterThan(0);
      expect(f.quantiles.p10).toBeLessThanOrEqual(f.quantiles.p50);
    }
    expect(fc.read).toContain("Not investment advice.");
    // ML service status is surfaced without blocking forecasts
    const status = (await api(base, "/api/v1/status")).json.data;
    expect(status.mlService.configured).toBe(true);
    expect(status.mlService.mode).toBe("ml_if_champion");
  });

  test("default baseline mode never depends on the ML sidecar even when it is unreachable", async () => {
    const { base } = await boot({ ML_SERVICE_URL: "http://127.0.0.1:9", ML_TIMEOUT_MS: "100" });
    const fc = (await api(base, "/api/v1/forecast/us_equity:SPY?interval=1m")).json.data;
    expect(fc.forecasts.every((f: any) => f.status === "ok" && f.fallback !== true)).toBe(true);
    const status = (await api(base, "/api/v1/status")).json.data;
    expect(status.mlService.configured).toBe(false);
  });
});

describe("drawings, layouts, watchlists", () => {
  test("drawing CRUD with optimistic version conflict, layout pane limits, watchlist updates", async () => {
    const { base } = await boot();
    const created = await api(base, "/api/v1/drawings", {
      method: "POST",
      body: JSON.stringify({ instrumentId: "us_equity:SPY", kind: "trendline", points: [{ time: 1798038000000, price: 684.1 }, { time: 1798038600000, price: 685.2 }], style: { color: "#4C8DFF", width: 2 } }),
    });
    expect(created.status).toBe(201);
    const d = created.json.data;
    expect(d.version).toBe(1);
    expect(d.points.length).toBe(2);
    const patched = await api(base, `/api/v1/drawings/${d.id}`, { method: "PATCH", body: JSON.stringify({ points: [{ time: 1798038000000, price: 684.5 }, { time: 1798038600000, price: 686.0 }], version: 1 }) });
    expect(patched.status).toBe(200);
    expect(patched.json.data.version).toBe(2);
    const conflict = await api(base, `/api/v1/drawings/${d.id}`, { method: "PATCH", body: JSON.stringify({ locked: true, version: 1 }) });
    expect(conflict.status).toBe(409);
    expect(conflict.json.error.code).toBe("VERSION_CONFLICT");
    const listed = await api(base, "/api/v1/drawings?instrumentId=us_equity:SPY");
    expect(listed.json.data.length).toBe(1);
    const deleted = await api(base, `/api/v1/drawings/${d.id}`, { method: "DELETE" });
    expect(deleted.json.data.deleted).toBe(true);
    expect((await api(base, "/api/v1/drawings")).json.data.length).toBe(0);

    const layout = await api(base, "/api/v1/layouts/default");
    expect(layout.json.data.name).toBe("Intraday Active");
    expect(layout.json.data.indicators.length).toBe(7);
    const inds = layout.json.data.indicators;
    const badLayout = await api(base, "/api/v1/layouts/default", {
      method: "PUT",
      body: JSON.stringify({
        indicators: [
          ...inds,
          { key: "x1", indicatorId: "atr", params: { period: 14 }, pane: "oscillator", visible: true, paneIndex: 4 },
        ],
      }),
    });
    expect(badLayout.status).toBe(400);
    expect(badLayout.json.error.code).toBe("TOO_MANY_PANES");
    const goodLayout = await api(base, "/api/v1/layouts/default", {
      method: "PUT",
      body: JSON.stringify({ indicators: [{ key: "rsi:14", indicatorId: "rsi", params: { period: 14 }, pane: "oscillator", visible: true, paneIndex: 1, color: "#4CC3FF" }], showForecastCone: false, logScale: true }),
    });
    expect(goodLayout.status).toBe(200);
    expect(goodLayout.json.data.indicators.length).toBe(1);
    expect(goodLayout.json.data.showForecastCone).toBe(false);
    expect(goodLayout.json.data.indicators[0].key).toBe("rsi:14");
    expect((await api(base, "/api/v1/layouts/default")).json.data.logScale).toBe(true);

    const wl = await api(base, "/api/v1/watchlists/default", { method: "PUT", body: JSON.stringify({ items: ["us_equity:SPY", "us_equity:NVDA", "crypto_spot:ETH-USD"], sort: "changePct" }) });
    expect(wl.status).toBe(200);
    expect(wl.json.data.items).toEqual(["us_equity:SPY", "us_equity:NVDA", "crypto_spot:ETH-USD"]);
    expect(wl.json.data.sort).toBe("changePct");
    const delDefault = await api(base, "/api/v1/watchlists/default", { method: "DELETE" });
    expect(delDefault.status).toBe(400);
  });
});
