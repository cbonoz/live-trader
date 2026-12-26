import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Elysia, file } from "elysia";
import { staticPlugin } from "@elysiajs/static";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  AlertCreateSchema,
  AlertUpdateSchema,
  AssetClassSchema,
  BarsQuerySchema,
  DrawingCreateSchema,
  DrawingUpdateSchema,
  InstrumentIdSchema,
  IntervalSchema,
  LayoutPutSchema,
  MAX_WATCHLIST,
  SearchQuerySchema,
  SessionSchema,
  WatchlistPutSchema,
  WhatIfRequestSchema,
} from "@livetrader/contracts";
import { DEFAULT_INDICATOR_CONFIGS, INDICATORS, makeIndicatorConfig } from "@livetrader/indicators";
import type { AlertCreate, AlertUpdate, DrawingCreate, DrawingUpdate, InstrumentId, Interval, Layout, LayoutPut, WatchlistPut, WhatIfRequest } from "@livetrader/contracts";
import type { AppConfig } from "./config";
import { loadConfig, redactSecrets } from "./config";
import { createDb, type DbHandle } from "./db/client";
import * as schema from "./db/schema";
import { MarketEngine } from "./engine/marketEngine";
import { createProvider } from "./marketdata/factory";
import type { MarketDataProvider } from "./marketdata/types";
import { ReplayService, RecapError } from "./replay/service";
import { AlertsService, AlertValidationError } from "./alerts/service";
import { WsGateway } from "./ws/gateway";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export interface AppContext {
  cfg: AppConfig;
  dbh: DbHandle;
  provider: MarketDataProvider;
  engine: MarketEngine;
  replay: ReplayService;
  alerts: AlertsService;
  gateway: WsGateway;
  startedAt: number;
}

export async function createContext(cfg: AppConfig = loadConfig()): Promise<AppContext> {
  const dbh = await createDb(cfg);
  const provider = createProvider(cfg);
  const engine = new MarketEngine(cfg, dbh, provider);
  await engine.init();
  const replay = new ReplayService(engine);
  const alerts = new AlertsService(engine, dbh);
  alerts.start();
  const gateway = new WsGateway(engine, cfg);
  return { cfg, dbh, provider, engine, replay, alerts, gateway, startedAt: Date.now() };
}

export async function closeContext(ctx: AppContext): Promise<void> {
  ctx.gateway.close();
  ctx.alerts.stop();
  await ctx.engine.close();
  await ctx.dbh.close();
}

function parse<T>(schema: z.ZodType<T>, input: unknown, what = "request"): T {
  const res = schema.safeParse(input);
  if (!res.success) {
    const details = res.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    throw new HttpError(400, "VALIDATION_ERROR", `Invalid ${what}: ${details.map((d) => `${d.path || "value"} ${d.message}`).join("; ")}`, false, details);
  }
  return res.data;
}

function instrumentParam(raw: string | undefined): InstrumentId {
  return parse(InstrumentIdSchema, raw, "instrumentId");
}

class FixedWindowLimiter {
  private buckets = new Map<string, { count: number; resetAt: number }>();
  check(key: string, limit: number, windowMs: number): boolean {
    const now = Date.now();
    const b = this.buckets.get(key);
    if (!b || now >= b.resetAt) {
      this.buckets.set(key, { count: 1, resetAt: now + windowMs });
      if (this.buckets.size > 5000) this.buckets.clear();
      return true;
    }
    if (b.count >= limit) return false;
    b.count++;
    return true;
  }
}

function isLocalOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(u.hostname);
  } catch {
    return false;
  }
}

function rowToDrawing(r: typeof schema.drawings.$inferSelect) {
  return {
    id: r.id,
    instrumentId: r.instrumentId,
    kind: r.kind,
    points: r.points,
    style: r.style,
    locked: r.locked,
    visible: r.visible,
    zIndex: r.zIndex,
    version: r.version,
    createdAt: Number(r.createdAt),
    updatedAt: Number(r.updatedAt),
  };
}

function rowToLayout(r: typeof schema.layouts.$inferSelect): Layout {
  return {
    id: r.id,
    name: r.name,
    indicators: r.indicators as unknown as Layout["indicators"],
    chartType: r.chartType as Layout["chartType"],
    showVolume: r.showVolume,
    showForecastCone: r.showForecastCone,
    logScale: r.logScale,
    updatedAt: Number(r.updatedAt),
  };
}

export async function createApp(ctx: AppContext) {
  const { cfg, engine, replay, alerts, gateway, dbh } = ctx;
  const db = dbh.db;
  const limiter = new FixedWindowLimiter();
  const app = new Elysia();

  const rateLimit = (name: string, limit: number, windowMs: number) => {
    if (!limiter.check(name, limit, windowMs)) {
      throw new HttpError(429, "RATE_LIMITED", "Too many requests; slow down and retry shortly.", true);
    }
  };
  const ensureInstrumentReady = async (id: string): Promise<void> => {
    try {
      await engine.waitInstrument(id);
    } catch {
      throw new HttpError(404, "INSTRUMENT_NOT_FOUND", `Unknown instrument: ${id}`);
    }
  };

  app.onRequest(({ request, set }) => {
    const url = new URL(request.url);
    set.headers["x-content-type-options"] = "nosniff";
    set.headers["x-frame-options"] = "DENY";
    set.headers["referrer-policy"] = "same-origin";
    set.headers["permissions-policy"] = "camera=(), microphone=(), geolocation=()";
    set.headers["cross-origin-opener-policy"] = "same-origin";
    set.headers["content-security-policy"] =
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";
    const origin = request.headers.get("origin");
    if (origin && isLocalOrigin(origin)) {
      set.headers["access-control-allow-origin"] = origin;
      set.headers["vary"] = "Origin";
    }
    if (url.pathname === "/ws" && !cfg.disableWsOriginCheck) {
      if (origin && !isLocalOrigin(origin)) {
        set.status = 403;
        return { error: { code: "FORBIDDEN_ORIGIN", message: "WebSocket connections are only allowed from local origins", retryable: false, requestId: randomUUID() } };
      }
    }
    if (request.method === "OPTIONS") {
      set.headers["access-control-allow-methods"] = "GET,POST,PUT,PATCH,DELETE,OPTIONS";
      set.headers["access-control-allow-headers"] = "content-type,idempotency-key";
      set.status = 204;
      return new Response(null, { status: 204 });
    }
    return undefined;
  });

  app.onError(({ code, error, set, request }) => {
    const requestId = randomUUID();
    set.headers["x-request-id"] = requestId;
    if (code === "NOT_FOUND") {
      set.status = 404;
      return { error: { code: "NOT_FOUND", message: "Not found", retryable: false, requestId } };
    }
    if (error instanceof HttpError) {
      set.status = error.status;
      return { error: { code: error.code, message: error.message, ...(error.details !== undefined ? { details: error.details } : {}), retryable: error.retryable, requestId } };
    }
    if (error instanceof AlertValidationError) {
      set.status = 400;
      return { error: { code: "ALERT_INVALID", message: error.message, retryable: false, requestId } };
    }
    if (error instanceof RecapError) {
      set.status = error.code === "UNKNOWN_INSTRUMENT" ? 404 : 400;
      return { error: { code: error.code, message: error.message, retryable: false, requestId } };
    }
    if (error instanceof z.ZodError) {
      set.status = 400;
      return { error: { code: "VALIDATION_ERROR", message: "Invalid request", details: error.issues, retryable: false, requestId } };
    }
    const safe = redactSecrets(error instanceof Error ? error.message : String(error), cfg);
    console.error(JSON.stringify({ level: "error", msg: "request_error", requestId, path: new URL(request.url).pathname, error: safe }));
    set.status = 500;
    return { error: { code: "INTERNAL_ERROR", message: "Unexpected server error", retryable: true, requestId } };
  });

  /* ---------------------------- health ---------------------------- */

  app.get("/healthz", () => ({
    data: { status: "ok", uptimeSec: Math.round((Date.now() - ctx.startedAt) / 1000), version: "1.0.0", mode: engine.getProviderStatus().providerId },
  }));

  app.get("/readyz", async ({ set }) => {
    let dbOk = false;
    try {
      await db.execute(sql`select 1 as ok`);
      dbOk = true;
    } catch {
      dbOk = false;
    }
    const providerStatus = engine.getProviderStatus();
    const providerOk = providerStatus.providerId === "demo" ? true : providerStatus.connected;
    const ready = dbOk && providerOk;
    set.status = ready ? 200 : 503;
    return { data: { ready, checks: { db: dbOk, dbKind: dbh.kind, provider: providerOk, providerConnected: providerStatus.connected, providerError: providerStatus.lastError } } };
  });

  app.get("/metrics", ({ set }) => {
    const mem = process.memoryUsage();
    const ws = gateway.metrics;
    const provider = engine.getProviderStatus();
    const lines = [
      `livetrader_uptime_seconds ${Math.round((Date.now() - ctx.startedAt) / 1000)}`,
      `livetrader_ws_connections ${ws.connections}`,
      `livetrader_ws_frames_sent_total ${ws.framesSent}`,
      `livetrader_ws_frames_received_total ${ws.framesReceived}`,
      `livetrader_ws_validation_failures_total ${ws.validationFailures}`,
      `livetrader_provider_connected ${provider.connected ? 1 : 0}`,
      `livetrader_provider_reconnects_total ${provider.reconnects}`,
      `livetrader_provider_ws_symbols ${provider.subscribedSymbols.length}`,
      `livetrader_heap_used_bytes ${mem.heapUsed}`,
      `livetrader_rss_bytes ${mem.rss}`,
    ];
    set.headers["content-type"] = "text/plain; version=0.0.4; charset=utf-8";
    return lines.join("\n") + "\n";
  });

  app.get("/api/v1/status", async () => ({ data: await engine.getAppStatus() }));

  /* ------------------------- instruments / session ------------------------- */

  app.get("/api/v1/instruments/search", async ({ query }) => {
    rateLimit("search", 240, 60_000);
    const q = parse(SearchQuerySchema, query, "search query");
    const results = await engine.searchInstruments(q.q, q.assetClass, q.limit);
    return { data: results, meta: { query: q.q, count: results.length } };
  });

  app.get("/api/v1/instruments/:instrumentId", async ({ params }) => {
    const id = instrumentParam(params.instrumentId);
    await ensureInstrumentReady(id);
    const instrument = await engine.getInstrument(id);
    if (!instrument) throw new HttpError(404, "INSTRUMENT_NOT_FOUND", `Unknown instrument: ${id}`);
    const session = engine.getSessionInfo(id);
    return { data: { instrument, session, entitlement: engine.getProviderStatus().entitlement } };
  });

  app.get("/api/v1/session/:instrumentId", async ({ params }) => {
    const id = instrumentParam(params.instrumentId);
    await ensureInstrumentReady(id);
    const session = engine.getSessionInfo(id);
    if (!session) throw new HttpError(404, "INSTRUMENT_NOT_FOUND", `Unknown instrument: ${id}`);
    return { data: session };
  });

  /* ------------------------------ market data ------------------------------ */

  app.get("/api/v1/bars/:instrumentId", async ({ params, query }) => {
    const id = instrumentParam(params.instrumentId);
    const q = parse(
      BarsQuerySchema.extend({
        interval: IntervalSchema.default("1m"),
      }),
      query,
      "bars query",
    );
    await ensureInstrumentReady(id);
    const bars = engine.getBars(id, q.interval as Interval, { limit: q.limit, from: q.from, to: q.to });
    const instrument = await engine.getInstrument(id);
    return {
      data: bars,
      meta: { instrumentId: id, interval: q.interval, count: bars.length, timezone: instrument?.timezone ?? "UTC", currency: instrument?.currency ?? "USD", tickSize: instrument?.tickSize ?? 0.01 },
    };
  });

  app.get("/api/v1/quote/:instrumentId", async ({ params }) => {
    const id = instrumentParam(params.instrumentId);
    await ensureInstrumentReady(id);
    const quote = engine.getQuote(id);
    if (!quote) throw new HttpError(404, "NO_QUOTE", "No quote available yet for this instrument");
    return { data: { quote, session: engine.getSessionInfo(id) } };
  });

  app.get("/api/v1/indicators/:instrumentId", async ({ params, query }) => {
    const id = instrumentParam(params.instrumentId);
    const q = parse(z.object({ interval: IntervalSchema.default("1m"), includeForming: z.coerce.boolean().default(true) }), query, "indicator query");
    await ensureInstrumentReady(id);
    const snapshot = engine.getIndicatorSnapshot(id, q.interval as Interval, q.includeForming);
    const technicals = engine.getTechnicals(id, q.interval as Interval, false);
    if (!snapshot) throw new HttpError(404, "NO_DATA", "No indicator snapshot available");
    return { data: { snapshot, technicals }, meta: { interval: q.interval } };
  });

  app.get("/api/v1/technicals/:instrumentId", async ({ params, query }) => {
    const id = instrumentParam(params.instrumentId);
    const q = parse(z.object({ interval: IntervalSchema.default("1m"), includeForming: z.coerce.boolean().default(false) }), query, "technicals query");
    await ensureInstrumentReady(id);
    const technicals = engine.getTechnicals(id, q.interval as Interval, q.includeForming);
    if (!technicals) throw new HttpError(404, "NO_DATA", "No technicals available yet");
    return { data: technicals };
  });

  app.get("/api/v1/forecast/:instrumentId", async ({ params, query }) => {
    const id = instrumentParam(params.instrumentId);
    const q = parse(
      z.object({
        interval: z.enum(["1m", "5m"]).default("1m"),
        horizonMinutes: z.coerce.number().int().optional(),
      }),
      query,
      "forecast query",
    );
    await ensureInstrumentReady(id);
    const bundle = await engine.getForecastBundle(id, q.interval);
    if (!bundle) throw new HttpError(404, "INSTRUMENT_NOT_FOUND", `Unknown instrument: ${id}`);
    if (q.horizonMinutes != null) {
      const forecasts = bundle.forecasts.filter((f) => f.horizonMinutes === q.horizonMinutes);
      return { data: { ...bundle, forecasts } };
    }
    return { data: bundle };
  });

  app.get("/api/v1/models/:modelVersion", async ({ params }) => {
    const version = decodeURIComponent(params.modelVersion);
    const card = await engine.getModelCard(version);
    if (!card) throw new HttpError(404, "MODEL_NOT_FOUND", `Unknown model version: ${version}`);
    return { data: card };
  });

  app.get("/api/v1/scorecards", async ({ query }) => {
    const q = parse(z.object({ modelVersion: z.string().optional() }), query, "scorecard query");
    const scorecard = await engine.getScorecard(q.modelVersion ? decodeURIComponent(q.modelVersion) : undefined);
    const models = await engine.listModelCards();
    return { data: { scorecard, models } };
  });

  /* --------------------------- drawings (CRUD) --------------------------- */

  app.get("/api/v1/drawings", async ({ query }) => {
    const q = parse(z.object({ instrumentId: InstrumentIdSchema.optional() }), query, "drawings query");
    const rows = q.instrumentId
      ? await db.select().from(schema.drawings).where(eq(schema.drawings.instrumentId, q.instrumentId)).orderBy(asc(schema.drawings.zIndex))
      : await db.select().from(schema.drawings).orderBy(asc(schema.drawings.zIndex));
    return { data: rows.map(rowToDrawing) };
  });

  app.post("/api/v1/drawings", async ({ body, set }) => {
    const input = parse(DrawingCreateSchema, body, "drawing") as DrawingCreate;
    const now = Date.now();
    const row: typeof schema.drawings.$inferInsert = {
      id: randomUUID(),
      instrumentId: input.instrumentId,
      kind: input.kind,
      points: input.points,
      style: input.style as Record<string, unknown>,
      locked: input.locked,
      visible: input.visible,
      zIndex: input.zIndex,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    await db.insert(schema.drawings).values(row);
    set.status = 201;
    return { data: rowToDrawing(row as typeof schema.drawings.$inferSelect) };
  });

  app.patch("/api/v1/drawings/:id", async ({ params, body }) => {
    const patch = parse(DrawingUpdateSchema, body, "drawing update") as DrawingUpdate;
    const rows = await db.select().from(schema.drawings).where(eq(schema.drawings.id, params.id)).limit(1);
    const cur = rows[0];
    if (!cur) throw new HttpError(404, "DRAWING_NOT_FOUND", "Drawing not found");
    if (patch.version != null && patch.version !== cur.version) {
      throw new HttpError(409, "VERSION_CONFLICT", "Drawing was modified elsewhere; reload and retry", true, { currentVersion: cur.version });
    }
    const set: Partial<typeof schema.drawings.$inferInsert> = { version: cur.version + 1, updatedAt: Date.now() };
    if (patch.points) set.points = patch.points;
    if (patch.style) set.style = patch.style as Record<string, unknown>;
    if (patch.locked != null) set.locked = patch.locked;
    if (patch.visible != null) set.visible = patch.visible;
    if (patch.zIndex != null) set.zIndex = patch.zIndex;
    await db.update(schema.drawings).set(set).where(eq(schema.drawings.id, params.id));
    const updated = await db.select().from(schema.drawings).where(eq(schema.drawings.id, params.id)).limit(1);
    return { data: rowToDrawing(updated[0]!) };
  });

  app.delete("/api/v1/drawings/:id", async ({ params }) => {
    const res = await db.delete(schema.drawings).where(eq(schema.drawings.id, params.id)).returning({ id: schema.drawings.id });
    if (!res.length) throw new HttpError(404, "DRAWING_NOT_FOUND", "Drawing not found");
    return { data: { deleted: true, id: params.id } };
  });

  /* ------------------------------- layouts ------------------------------- */

  async function ensureDefaultLayout(): Promise<Layout> {
    const rows = await db.select().from(schema.layouts).where(eq(schema.layouts.id, "default")).limit(1);
    if (rows[0]) return rowToLayout(rows[0]);
    const now = Date.now();
    const row: typeof schema.layouts.$inferInsert = {
      id: "default",
      name: "Intraday Active",
      indicators: DEFAULT_INDICATOR_CONFIGS as unknown as Array<Record<string, unknown>>,
      chartType: "candles",
      showVolume: true,
      showForecastCone: true,
      logScale: false,
      updatedAt: now,
    };
    await db.insert(schema.layouts).values(row).onConflictDoNothing();
    const again = await db.select().from(schema.layouts).where(eq(schema.layouts.id, "default")).limit(1);
    return rowToLayout(again[0]!);
  }

  function sanitizeLayoutPatch(patch: LayoutPut): LayoutPut {
    if (!patch.indicators) return patch;
    const sanitized = patch.indicators.map((c) => {
      if (!INDICATORS[c.indicatorId]) throw new HttpError(400, "VALIDATION_ERROR", `Unknown indicator: ${c.indicatorId}`);
      const paneIndex = c.paneIndex != null ? Math.min(3, Math.max(1, Math.floor(c.paneIndex))) : undefined;
      const cfgInd = makeIndicatorConfig(c.indicatorId, c.params, {
        ...(c.color ? { color: c.color } : {}),
        visible: c.visible,
        ...(paneIndex != null ? { paneIndex } : {}),
      });
      return cfgInd;
    });
    const oscillatorPanes = sanitized.filter((i) => i.pane === "oscillator" && i.visible !== false);
    if (oscillatorPanes.length > 3) throw new HttpError(400, "TOO_MANY_PANES", "At most three oscillator panes are supported (volume counts as a pane); remove or replace an indicator");
    return { ...patch, indicators: sanitized };
  }

  app.get("/api/v1/layouts", async () => {
    const rows = await db.select().from(schema.layouts).orderBy(asc(schema.layouts.id));
    const list = rows.map(rowToLayout);
    if (!list.some((l) => l.id === "default")) list.unshift(await ensureDefaultLayout());
    return { data: list };
  });

  app.get("/api/v1/layouts/:id", async ({ params }) => {
    if (params.id === "default") return { data: await ensureDefaultLayout() };
    const rows = await db.select().from(schema.layouts).where(eq(schema.layouts.id, params.id)).limit(1);
    if (!rows[0]) throw new HttpError(404, "LAYOUT_NOT_FOUND", "Layout not found");
    return { data: rowToLayout(rows[0]) };
  });

  app.put("/api/v1/layouts/:id", async ({ params, body }) => {
    const patch = sanitizeLayoutPatch(parse(LayoutPutSchema, body, "layout") as LayoutPut);
    const id = params.id === "default" ? "default" : params.id.slice(0, 80);
    const existing = await db.select().from(schema.layouts).where(eq(schema.layouts.id, id)).limit(1);
    const now = Date.now();
    if (!existing[0]) {
      const base = id === "default" ? await ensureDefaultLayout() : null;
      const row: typeof schema.layouts.$inferInsert = {
        id,
        name: patch.name ?? base?.name ?? "Custom Layout",
        indicators: (patch.indicators ?? base?.indicators ?? DEFAULT_INDICATOR_CONFIGS) as unknown as Array<Record<string, unknown>>,
        chartType: patch.chartType ?? base?.chartType ?? "candles",
        showVolume: patch.showVolume ?? base?.showVolume ?? true,
        showForecastCone: patch.showForecastCone ?? base?.showForecastCone ?? true,
        logScale: patch.logScale ?? base?.logScale ?? false,
        updatedAt: now,
      };
      await db.insert(schema.layouts).values(row);
      return { data: rowToLayout(row as typeof schema.layouts.$inferSelect) };
    }
    const cur = existing[0];
    const set: Partial<typeof schema.layouts.$inferInsert> = { updatedAt: now };
    if (patch.name != null) set.name = patch.name;
    if (patch.indicators != null) set.indicators = patch.indicators as unknown as Array<Record<string, unknown>>;
    if (patch.chartType != null) set.chartType = patch.chartType;
    if (patch.showVolume != null) set.showVolume = patch.showVolume;
    if (patch.showForecastCone != null) set.showForecastCone = patch.showForecastCone;
    if (patch.logScale != null) set.logScale = patch.logScale;
    await db.update(schema.layouts).set(set).where(eq(schema.layouts.id, id));
    const updated = await db.select().from(schema.layouts).where(eq(schema.layouts.id, id)).limit(1);
    return { data: rowToLayout(updated[0] ?? cur) };
  });

  /* ------------------------------ watchlists ------------------------------ */

  async function getWatchlist(id: string) {
    const rows = await db.select().from(schema.watchlists).where(eq(schema.watchlists.id, id)).limit(1);
    const row = rows[0];
    if (!row) return null;
    const items = await db.select().from(schema.watchlistItems).where(eq(schema.watchlistItems.watchlistId, id)).orderBy(asc(schema.watchlistItems.position));
    return { id: row.id, name: row.name, items: items.map((i) => i.instrumentId), sort: row.sort as "manual" | "changePct" | "relativeVolume", updatedAt: Number(row.updatedAt) };
  }

  async function ensureDefaultWatchlist() {
    const existing = await getWatchlist("default");
    if (existing) return existing;
    const now = Date.now();
    await db.insert(schema.watchlists).values({ id: "default", name: "Focus List", sort: "manual", updatedAt: now }).onConflictDoNothing();
    const items = cfg.defaultWatchlist.slice(0, MAX_WATCHLIST);
    for (let i = 0; i < items.length; i++) {
      await db.insert(schema.watchlistItems).values({ watchlistId: "default", instrumentId: items[i]!, position: i }).onConflictDoNothing();
    }
    await engine.setDesiredInstruments(items);
    return (await getWatchlist("default"))!;
  }

  app.get("/api/v1/watchlists", async () => {
    await ensureDefaultWatchlist();
    const rows = await db.select().from(schema.watchlists).orderBy(asc(schema.watchlists.id));
    const out = [];
    for (const r of rows) {
      const wl = await getWatchlist(r.id);
      if (wl) out.push(wl);
    }
    return { data: out };
  });

  app.post("/api/v1/watchlists", async ({ body, set }) => {
    const input = parse(z.object({ name: z.string().min(1).max(60), items: z.array(InstrumentIdSchema).max(MAX_WATCHLIST).default([]) }), body, "watchlist");
    const id = randomUUID();
    const now = Date.now();
    await db.insert(schema.watchlists).values({ id, name: input.name, sort: "manual", updatedAt: now });
    for (let i = 0; i < input.items.length; i++) {
      await db.insert(schema.watchlistItems).values({ watchlistId: id, instrumentId: input.items[i]!, position: i });
    }
    set.status = 201;
    return { data: await getWatchlist(id) };
  });

  app.put("/api/v1/watchlists/:id", async ({ params, body }) => {
    const id = params.id.slice(0, 80);
    const patch = parse(WatchlistPutSchema, body, "watchlist update") as WatchlistPut;
    if (id === "default") await ensureDefaultWatchlist();
    const rows = await db.select().from(schema.watchlists).where(eq(schema.watchlists.id, id)).limit(1);
    if (!rows[0]) throw new HttpError(404, "WATCHLIST_NOT_FOUND", "Watchlist not found");
    const now = Date.now();
    await db.update(schema.watchlists).set({ updatedAt: now, ...(patch.sort ? { sort: patch.sort } : {}) }).where(eq(schema.watchlists.id, id));
    if (patch.items) {
      const unique = [...new Set(patch.items)].slice(0, MAX_WATCHLIST);
      await db.delete(schema.watchlistItems).where(eq(schema.watchlistItems.watchlistId, id));
      for (let i = 0; i < unique.length; i++) {
        await db.insert(schema.watchlistItems).values({ watchlistId: id, instrumentId: unique[i]!, position: i }).onConflictDoNothing();
      }
    }
    return { data: await getWatchlist(id) };
  });

  app.delete("/api/v1/watchlists/:id", async ({ params }) => {
    if (params.id === "default") throw new HttpError(400, "DEFAULT_WATCHLIST", "The default watchlist cannot be deleted");
    await db.delete(schema.watchlistItems).where(eq(schema.watchlistItems.watchlistId, params.id));
    const res = await db.delete(schema.watchlists).where(eq(schema.watchlists.id, params.id)).returning({ id: schema.watchlists.id });
    if (!res.length) throw new HttpError(404, "WATCHLIST_NOT_FOUND", "Watchlist not found");
    return { data: { deleted: true } };
  });

  /* -------------------------------- alerts -------------------------------- */

  app.get("/api/v1/alerts/events", async ({ query }) => {
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(500).default(100), alertId: z.string().optional() }), query, "alert events query");
    return { data: await alerts.listEvents(q.limit, q.alertId) };
  });

  app.get("/api/v1/alerts", async ({ query }) => {
    const q = parse(z.object({ instrumentId: InstrumentIdSchema.optional() }), query, "alerts query");
    return { data: await alerts.list(q.instrumentId) };
  });

  app.post("/api/v1/alerts", async ({ body, set }) => {
    rateLimit("alerts_create", 120, 60_000);
    const input = parse(AlertCreateSchema, body, "alert") as AlertCreate;
    await engine.waitInstrument(input.instrumentId).catch(() => null);
    set.status = 201;
    return { data: await alerts.create(input) };
  });

  app.patch("/api/v1/alerts/:id", async ({ params, body }) => {
    const patch = parse(AlertUpdateSchema, body, "alert update") as AlertUpdate;
    const updated = await alerts.update(params.id, patch);
    if (!updated) throw new HttpError(404, "ALERT_NOT_FOUND", "Alert not found");
    return { data: updated };
  });

  app.delete("/api/v1/alerts/:id", async ({ params }) => {
    const ok = await alerts.delete(params.id);
    if (!ok) throw new HttpError(404, "ALERT_NOT_FOUND", "Alert not found");
    return { data: { deleted: true } };
  });

  /* ----------------------------- recap / replay ----------------------------- */

  app.get("/api/v1/recap/:instrumentId/availability", async ({ params }) => {
    const id = instrumentParam(params.instrumentId);
    return { data: await replay.availability(id) };
  });

  app.post("/api/v1/recap/what-if", async ({ body }) => {
    rateLimit("whatif", 120, 60_000);
    const input = parse(WhatIfRequestSchema, body, "what-if request") as WhatIfRequest;
    return { data: await replay.whatIf(input) };
  });

  app.get("/api/v1/recap/:instrumentId", async ({ params, query }) => {
    rateLimit("recap", 180, 60_000);
    const id = instrumentParam(params.instrumentId);
    const q = parse(
      z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        interval: z.enum(["1m", "5m"]).default("1m"),
        session: SessionSchema.default("regular"),
      }),
      query,
      "recap query",
    );
    let date = q.date;
    if (!date) {
      const avail = await replay.availability(id);
      date = avail.defaultDate ?? avail.dates.filter((d) => d.available).slice(-1)[0]?.date;
      if (!date) throw new HttpError(404, "NO_RECAP_DATES", "No replay dates are available for this instrument");
    }
    try {
      const data = await replay.recap(id, date, q.interval, q.session);
      return { data };
    } catch (e) {
      if (e instanceof RecapError && e.code === "UNAVAILABLE_DATE") {
        const avail = await replay.availability(id);
        throw new HttpError(400, "UNAVAILABLE_DATE", e.message, false, { availability: avail });
      }
      throw e;
    }
  });

  /* --------------------------- demo mode helpers --------------------------- */

  app.get("/api/v1/demo/clock", async () => {
    if (engine.getProviderStatus().providerId !== "demo") throw new HttpError(404, "NOT_DEMO", "Demo clock is only available in Demo Mode");
    const now = engine.now();
    return { data: { virtualNow: now, label: "Virtual Demo session clock (simulated data, not real market prices)", speed: cfg.demoVirtualSpeed, scenario: cfg.demoScenario } };
  });

  /* ---------------------------------- ws ---------------------------------- */

  app.ws("/ws", {
    open(ws: any) {
      gateway.handleOpen(ws);
    },
    message(ws: any, message: unknown) {
      gateway.handleMessage(ws, message);
    },
    close(ws: any) {
      gateway.handleClose(ws);
    },
  });

  /* -------------------------- static web assets -------------------------- */

  const indexHtml = join(cfg.webDistDir, "index.html");
  if (existsSync(indexHtml)) {
    try {
      app.use(await staticPlugin({ assets: cfg.webDistDir, prefix: "/", alwaysStatic: false, indexHTML: false, silent: true }));
    } catch {
      // static plugin optional
    }
    // Explicit root + SPA fallback. staticPlugin serves hashed /assets files; any non-API GET falls back to index.html.
    app.get("/", () => file(indexHtml));
    app.get("/*", ({ request, set }) => {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/api/") || url.pathname === "/ws") {
        set.status = 404;
        return { error: { code: "NOT_FOUND", message: "Not found", retryable: false, requestId: randomUUID() } };
      }
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
      if (rel && !rel.includes("..")) {
        const candidate = join(cfg.webDistDir, rel);
        if (existsSync(candidate)) return file(candidate);
      }
      return file(indexHtml);
    });
  } else {
    app.get("/", () => ({ data: { name: "LiveTrader API", message: "Web client not built. Run `bun run build` or use the Vite dev server.", health: "/healthz" } }));
  }

  return app;
}

