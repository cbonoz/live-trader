import { randomUUID } from "node:crypto";
import { INTERVAL_MS, MAX_WATCHLIST, InstrumentIdSchema, WsClientMessageSchema } from "@livetrader/contracts";
import type { Bar, Forecast, Interval, Quote, SessionInfo, WsChannel, WatchlistQuote } from "@livetrader/contracts";
import type { AppConfig } from "../config";
import type { MarketEngine } from "../engine/marketEngine";

interface WsLike {
  send(data: string): unknown;
  close(code?: number, reason?: string): unknown;
  raw?: unknown;
  id?: string;
}

interface Conn {
  id: string;
  ws: WsLike;
  focusInstrumentId: string | null;
  interval: Interval;
  channels: Set<WsChannel>;
  watchlist: string[];
  seq: Map<string, number>;
  queue: Promise<void>;
  msgTimes: number[];
  closed: boolean;
}

export interface GatewayMetrics {
  connections: number;
  totalConnections: number;
  framesSent: number;
  framesReceived: number;
  validationFailures: number;
}

export class WsGateway {
  private conns = new Map<string, Conn>();
  private unsubs: Array<() => void> = [];
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private watchlistTimer: ReturnType<typeof setInterval> | null = null;
  private lastProviderErrorKey = "";
  readonly metrics: GatewayMetrics = { connections: 0, totalConnections: 0, framesSent: 0, framesReceived: 0, validationFailures: 0 };

  constructor(
    private readonly engine: MarketEngine,
    private readonly cfg: AppConfig,
  ) {
    this.attachEngine();
    this.heartbeatTimer = setInterval(() => this.sendHeartbeats(), 10_000);
    this.watchlistTimer = setInterval(() => this.flushWatchlists(), 1000);
    for (const t of [this.heartbeatTimer, this.watchlistTimer]) {
      if (t && typeof t === "object" && "unref" in t) t.unref();
    }
  }

  private connId(ws: WsLike): string {
    const raw = ws.raw as Record<string, unknown> | undefined;
    if (raw) {
      if (typeof raw.__ltConnId === "string") return raw.__ltConnId;
      const id = randomUUID();
      raw.__ltConnId = id;
      return id;
    }
    if (!ws.id) ws.id = randomUUID();
    return ws.id;
  }

  private send(conn: Conn, frame: Record<string, unknown>): void {
    if (conn.closed) return;
    try {
      conn.ws.send(JSON.stringify(frame));
      this.metrics.framesSent++;
    } catch {
      // socket gone; close handler cleans up
    }
  }

  private sendError(conn: Conn, code: string, message: string, retryable = false, id?: string): void {
    this.send(conn, { v: 1, type: "error", ts: this.engine.now(), ...(id ? { id } : {}), data: { code, message, retryable } });
  }

  private seqFor(conn: Conn, instrumentId: string): number {
    const next = (conn.seq.get(instrumentId) ?? 0) + 1;
    conn.seq.set(instrumentId, next);
    return next;
  }

  /* ------------------------------------------------------------------ */
  /* Elysia .ws() handlers                                               */
  /* ------------------------------------------------------------------ */

  handleOpen(ws: WsLike): void {
    const id = this.connId(ws);
    const conn: Conn = {
      id,
      ws,
      focusInstrumentId: null,
      interval: "1m",
      channels: new Set(["quote", "bars", "indicators", "forecast"]),
      watchlist: [...this.cfg.defaultWatchlist],
      seq: new Map(),
      queue: Promise.resolve(),
      msgTimes: [],
      closed: false,
    };
    this.conns.set(id, conn);
    this.metrics.connections = this.conns.size;
    this.metrics.totalConnections++;
    this.send(conn, {
      v: 1,
      type: "hello",
      ts: this.engine.now(),
      data: { connectionId: id, serverTime: Date.now(), heartbeatMs: 10_000, protocol: 1 },
    });
    void this.reconcileDesired().catch(() => {});
  }

  handleMessage(ws: WsLike, message: unknown): void {
    const id = this.connId(ws);
    const conn = this.conns.get(id);
    if (!conn) return;
    this.metrics.framesReceived++;
    // Elysia already JSON-parses object payloads; raw strings / binary frames arrive unparsed.
    const isRaw = typeof message === "string" || message instanceof Uint8Array || Buffer.isBuffer(message);
    const raw = typeof message === "string" ? message : message instanceof Uint8Array || Buffer.isBuffer(message) ? Buffer.from(message).toString("utf8") : "";
    if (isRaw && raw.length > 32_768) {
      this.metrics.validationFailures++;
      this.sendError(conn, "FRAME_TOO_LARGE", "WebSocket frame exceeds 32 KiB limit");
      return;
    }
    // Rate limit: 80 client messages per 10s per connection
    const now = Date.now();
    conn.msgTimes = conn.msgTimes.filter((t) => now - t < 10_000);
    if (conn.msgTimes.length >= 80) {
      this.sendError(conn, "RATE_LIMITED", "Too many messages; closing connection");
      try {
        conn.ws.close(1008, "rate limited");
      } catch {
        // ignore
      }
      return;
    }
    conn.msgTimes.push(now);
    let parsedJson: unknown;
    if (isRaw) {
      try {
        parsedJson = JSON.parse(raw);
      } catch {
        this.metrics.validationFailures++;
        this.sendError(conn, "INVALID_JSON", "Frame is not valid JSON");
        return;
      }
    } else {
      parsedJson = message;
    }
    const parsed = WsClientMessageSchema.safeParse(parsedJson);
    if (!parsed.success) {
      this.metrics.validationFailures++;
      const issue = parsed.error.issues[0];
      this.sendError(conn, "INVALID_MESSAGE", `Invalid frame: ${issue ? `${issue.path.join(".")} ${issue.message}` : "schema error"}`, false, (parsedJson as { id?: string })?.id);
      return;
    }
    const msg = parsed.data;
    conn.queue = conn.queue
      .then(() => this.handleClientMessage(conn, msg))
      .catch(() => this.sendError(conn, "INTERNAL_ERROR", "Failed to process message", true, msg.id));
  }

  handleClose(ws: WsLike): void {
    const id = this.connId(ws);
    const conn = this.conns.get(id);
    if (!conn) return;
    conn.closed = true;
    this.conns.delete(id);
    this.metrics.connections = this.conns.size;
    void this.reconcileDesired().catch(() => {});
  }

  private async handleClientMessage(conn: Conn, msg: import("@livetrader/contracts").WsClientMessage): Promise<void> {
    if (conn.closed) return;
    switch (msg.type) {
      case "ping": {
        this.send(conn, { v: 1, type: "heartbeat", ts: this.engine.now() });
        return;
      }
      case "unsubscribe": {
        if (conn.focusInstrumentId === msg.instrumentId) {
          conn.focusInstrumentId = null;
          await this.reconcileDesired();
        }
        return;
      }
      case "subscribe": {
        try {
          await this.engine.waitInstrument(msg.instrumentId);
        } catch {
          this.sendError(conn, "INSTRUMENT_NOT_FOUND", `Unknown instrument: ${msg.instrumentId}`, false, msg.id);
          return;
        }
        const lastSeq = conn.seq.get(msg.instrumentId) ?? 0;
        conn.focusInstrumentId = msg.instrumentId;
        conn.interval = msg.interval;
        conn.channels = new Set(msg.channels);
        this.send(conn, {
          v: 1,
          type: "subscribed",
          ts: this.engine.now(),
          ...(msg.id ? { id: msg.id } : {}),
          data: { instrumentId: msg.instrumentId, interval: msg.interval, channels: msg.channels, lastSeq },
        });
        void this.reconcileDesired().catch(() => {});
        await this.sendSnapshotFrames(conn, msg.instrumentId, msg.interval);
        return;
      }
      case "set_interval": {
        conn.interval = msg.interval;
        if (conn.focusInstrumentId) await this.sendSnapshotFrames(conn, conn.focusInstrumentId, msg.interval);
        return;
      }
      case "set_watchlist": {
        const ids: string[] = [];
        for (const id of msg.instrumentIds) {
          if (!InstrumentIdSchema.safeParse(id).success) continue;
          if (!ids.includes(id)) ids.push(id);
          if (ids.length >= MAX_WATCHLIST) break;
        }
        conn.watchlist = ids;
        await this.reconcileDesired();
        this.sendWatchlistBatch(conn);
        return;
      }
    }
  }

  private async sendSnapshotFrames(conn: Conn, instrumentId: string, interval: Interval): Promise<void> {
    const now = this.engine.now();
    if (conn.channels.has("quote")) {
      const quote = this.engine.getQuote(instrumentId);
      if (quote) this.send(conn, { v: 1, type: "quote", ts: now, seq: this.seqFor(conn, instrumentId), data: quote });
    }
    if (conn.channels.has("bars")) {
      const forming = this.engine.getFormingBar(instrumentId, interval);
      if (forming) {
        this.send(conn, { v: 1, type: "bar_update", ts: now, seq: this.seqFor(conn, instrumentId), data: { instrumentId, interval, bar: forming } });
      }
    }
    if (conn.channels.has("indicators")) {
      const snapshot = this.engine.getIndicatorSnapshot(instrumentId, interval, true);
      if (snapshot) {
        this.send(conn, { v: 1, type: "indicators", ts: now, seq: this.seqFor(conn, instrumentId), data: snapshot });
      }
    }
    if (conn.channels.has("forecast") && (interval === "1m" || interval === "5m")) {
      const bundle = await this.engine.getForecastBundle(instrumentId, interval);
      if (bundle) {
        for (const f of bundle.forecasts) {
          this.send(conn, { v: 1, type: "forecast", ts: now, seq: this.seqFor(conn, instrumentId), data: f });
        }
      }
    }
    const session = this.engine.getSessionInfo(instrumentId);
    if (session) {
      this.send(conn, { v: 1, type: "session", ts: now, seq: this.seqFor(conn, instrumentId), data: session });
    }
  }

  /* ------------------------------------------------------------------ */
  /* Engine event fan-out                                                */
  /* ------------------------------------------------------------------ */

  private attachEngine(): void {
    this.unsubs.push(
      this.engine.on("quote", ({ instrumentId, quote }: { instrumentId: string; quote: Quote }) => {
        for (const conn of this.conns.values()) {
          if (conn.focusInstrumentId === instrumentId && conn.channels.has("quote") && !conn.closed) {
            this.send(conn, { v: 1, type: "quote", ts: this.engine.now(), seq: this.seqFor(conn, instrumentId), data: quote });
          }
        }
      }),
    );
    this.unsubs.push(
      this.engine.on("bar_update", ({ instrumentId, bar1m }: { instrumentId: string; bar1m: Bar }) => {
        for (const conn of this.conns.values()) {
          if (conn.focusInstrumentId !== instrumentId || !conn.channels.has("bars") || conn.closed) continue;
          const bar = conn.interval === "1m" ? bar1m : this.engine.getFormingBar(instrumentId, conn.interval);
          if (!bar) continue;
          this.send(conn, { v: 1, type: "bar_update", ts: this.engine.now(), seq: this.seqFor(conn, instrumentId), data: { instrumentId, interval: conn.interval, bar } });
        }
      }),
    );
    this.unsubs.push(
      this.engine.on("bar_close", ({ instrumentId, interval, bar }: { instrumentId: string; interval: Interval; bar: Bar }) => {
        for (const conn of this.conns.values()) {
          if (conn.focusInstrumentId !== instrumentId || conn.interval !== interval || !conn.channels.has("bars") || conn.closed) continue;
          this.send(conn, { v: 1, type: "bar_close", ts: this.engine.now(), seq: this.seqFor(conn, instrumentId), data: { instrumentId, interval, bar } });
        }
      }),
    );
    this.unsubs.push(
      this.engine.on("bar_correction", ({ instrumentId, interval, bar, reason }: { instrumentId: string; interval: Interval; bar: Bar; reason: string }) => {
        for (const conn of this.conns.values()) {
          if (conn.focusInstrumentId !== instrumentId || conn.interval !== interval || !conn.channels.has("bars") || conn.closed) continue;
          this.send(conn, { v: 1, type: "bar_correction", ts: this.engine.now(), seq: this.seqFor(conn, instrumentId), data: { instrumentId, interval, bar, reason } });
        }
      }),
    );
    this.unsubs.push(
      this.engine.on("indicators", ({ instrumentId, interval, snapshot }: { instrumentId: string; interval: Interval; snapshot: unknown }) => {
        for (const conn of this.conns.values()) {
          if (conn.focusInstrumentId !== instrumentId || conn.interval !== interval || !conn.channels.has("indicators") || conn.closed) continue;
          this.send(conn, { v: 1, type: "indicators", ts: this.engine.now(), seq: this.seqFor(conn, instrumentId), data: snapshot });
        }
      }),
    );
    this.unsubs.push(
      this.engine.on("forecast", ({ instrumentId, forecast }: { instrumentId: string; forecast: Forecast }) => {
        for (const conn of this.conns.values()) {
          if (conn.focusInstrumentId !== instrumentId || conn.interval !== forecast.interval || !conn.channels.has("forecast") || conn.closed) continue;
          this.send(conn, { v: 1, type: "forecast", ts: this.engine.now(), seq: this.seqFor(conn, instrumentId), data: forecast });
        }
      }),
    );
    this.unsubs.push(
      this.engine.on("session", ({ instrumentId, session }: { instrumentId: string; session: SessionInfo }) => {
        for (const conn of this.conns.values()) {
          if (conn.focusInstrumentId === instrumentId && !conn.closed) {
            this.send(conn, { v: 1, type: "session", ts: this.engine.now(), seq: this.seqFor(conn, instrumentId), data: session });
          }
        }
      }),
    );
    this.unsubs.push(
      this.engine.on("alert_event", (event: unknown) => {
        for (const conn of this.conns.values()) {
          if (!conn.closed) this.send(conn, { v: 1, type: "alert_event", ts: this.engine.now(), data: event });
        }
      }),
    );
    this.unsubs.push(
      this.engine.on("provider_status", (status: { lastError: string | null }) => {
        const key = status.lastError ?? "";
        if (key && key !== this.lastProviderErrorKey) {
          this.lastProviderErrorKey = key;
          for (const conn of this.conns.values()) {
            if (!conn.closed) this.sendError(conn, "PROVIDER_ERROR", key, true);
          }
        } else if (!key) {
          this.lastProviderErrorKey = "";
        }
      }),
    );
  }

  /** All symbols any connected client needs (focus + watchlist). */
  private desiredSymbols(): string[] {
    const ids = new Set<string>();
    for (const conn of this.conns.values()) {
      if (conn.focusInstrumentId) ids.add(conn.focusInstrumentId);
      for (const w of conn.watchlist) ids.add(w);
    }
    return [...ids];
  }

  private async reconcileDesired(): Promise<void> {
    await this.engine.setDesiredInstruments(this.desiredSymbols());
  }

  private sendHeartbeats(): void {
    const ts = this.engine.now();
    for (const conn of this.conns.values()) {
      if (!conn.closed) this.send(conn, { v: 1, type: "heartbeat", ts });
    }
  }

  private sendWatchlistBatch(conn: Conn): void {
    if (conn.closed || !conn.watchlist.length) return;
    const quotes: WatchlistQuote[] = [];
    for (const id of conn.watchlist) {
      const q = this.engine.getWatchlistQuote(id);
      if (q) quotes.push(q);
    }
    if (quotes.length) this.send(conn, { v: 1, type: "watchlist_quotes", ts: this.engine.now(), data: { quotes } });
  }

  private flushWatchlists(): void {
    for (const conn of this.conns.values()) this.sendWatchlistBatch(conn);
  }

  /** Ensure a symbol is loaded before API handlers read it. */
  async ensureReady(instrumentId: string): Promise<void> {
    await this.engine.waitInstrument(instrumentId);
  }

  close(): void {
    for (const u of this.unsubs) u();
    this.unsubs = [];
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.watchlistTimer) clearInterval(this.watchlistTimer);
    for (const conn of this.conns.values()) {
      conn.closed = true;
      try {
        conn.ws.close(1001, "server shutting down");
        (conn.ws as unknown as { terminate?: () => void }).terminate?.();
      } catch {
        // ignore
      }
    }
    this.conns.clear();
    this.metrics.connections = 0;
  }
}

export const _wsIntervalMs = INTERVAL_MS;
