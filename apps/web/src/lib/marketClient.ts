import type {
  AlertEvent,
  Bar,
  Forecast,
  IndicatorSnapshotMessage,
  Interval,
  Quote,
  SessionInfo,
  WsChannel,
  WsClientMessage,
  WsServerMessage,
  WatchlistQuote,
} from "@livetrader/contracts";

export type ConnectionStatus = "connecting" | "connected" | "reconnecting" | "disconnected";

export interface MarketState {
  connection: ConnectionStatus;
  connectionSince: number;
  lastMessageAt: number | null;
  lastError: string | null;
  reconnects: number;
  resyncNotice: string | null;
  quotes: Record<string, Quote>;
  sessions: Record<string, SessionInfo>;
  watchlistQuotes: Record<string, WatchlistQuote>;
  forecasts: Record<string, Partial<Record<number, Forecast>>>;
  indicators: Record<string, IndicatorSnapshotMessage>;
  alertEvents: AlertEvent[];
  lastAlertEventAt: number | null;
}

type Handler = (payload: any) => void;

const DEFAULT_CHANNELS: WsChannel[] = ["quote", "bars", "indicators", "forecast"];

export class MarketClient {
  private ws: WebSocket | null = null;
  private intentionalClose = false;
  private status: ConnectionStatus = "disconnected";
  private stateSince = Date.now();
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private helloTimeout: ReturnType<typeof setTimeout> | null = null;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;
  private handlers = new Map<string, Set<Handler>>();
  private stateListeners = new Set<() => void>();
  private focusInstrumentId: string | null = null;
  private interval: Interval = "1m";
  private watchlist: string[] = [];
  private channels: WsChannel[] = DEFAULT_CHANNELS;
  private lastSeq = new Map<string, number>();
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private connectedOnce = false;

  state: MarketState = {
    connection: "disconnected",
    connectionSince: Date.now(),
    lastMessageAt: null,
    lastError: null,
    reconnects: 0,
    resyncNotice: null,
    quotes: {},
    sessions: {},
    watchlistQuotes: {},
    forecasts: {},
    indicators: {},
    alertEvents: [],
    lastAlertEventAt: null,
  };

  getSnapshot = (): MarketState => this.state;

  subscribeState = (cb: () => void): (() => void) => {
    this.stateListeners.add(cb);
    return () => this.stateListeners.delete(cb);
  };

  on(event: string, handler: Handler): () => void {
    let set = this.handlers.get(event);
    if (!set) {
      set = new Set();
      this.handlers.set(event, set);
    }
    set.add(handler);
    return () => set!.delete(handler);
  }

  private emit(event: string, payload?: unknown): void {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const h of set) {
      try {
        h(payload);
      } catch {
        // listener errors must not break the socket
      }
    }
  }

  private setState(patch: Partial<MarketState>, notifyNow = false): void {
    Object.assign(this.state, patch);
    if (notifyNow) {
      this.notify();
    } else if (!this.notifyTimer) {
      // Coalesce high-frequency quote/bar store updates (~12 Hz max) so React trees stay calm.
      this.notifyTimer = setTimeout(() => {
        this.notifyTimer = null;
        this.notify();
      }, 80);
    }
  }

  private notify(): void {
    for (const l of this.stateListeners) {
      try {
        l();
      } catch {
        // ignore
      }
    }
  }

  private setConnection(status: ConnectionStatus, patch: Partial<MarketState> = {}): void {
    if (status !== this.status) this.stateSince = Date.now();
    this.status = status;
    this.setState({ connection: status, connectionSince: this.stateSince, ...patch }, true);
  }

  connect(): void {
    this.intentionalClose = false;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    this.open();
  }

  private open(): void {
    if (this.intentionalClose) return;
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    let ws: WebSocket;
    try {
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    if (!this.connectedOnce) this.setConnection("connecting");
    this.helloTimeout = setTimeout(() => {
      if (this.ws === ws && !this.connectedOnce) {
        try {
          ws.close();
        } catch {
          // ignore
        }
      }
    }, 5000);
    ws.onopen = () => {
      // wait for hello before marking connected
    };
    ws.onmessage = (ev) => {
      this.handleRawMessage(ev.data);
    };
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      this.clearHeartbeat();
      if (this.helloTimeout) clearTimeout(this.helloTimeout);
      if (this.intentionalClose) {
        this.setConnection("disconnected");
        return;
      }
      this.setConnection(this.connectedOnce ? "reconnecting" : "connecting");
      this.scheduleReconnect();
    };
    ws.onerror = () => {
      // onclose follows and drives reconnect
    };
  }

  private scheduleReconnect(): void {
    if (this.intentionalClose || this.reconnectTimer) return;
    this.reconnectAttempts++;
    const base = Math.min(15_000, 500 * 2 ** Math.min(5, this.reconnectAttempts - 1));
    const jitter = Math.floor(Math.random() * Math.min(500, base * 0.3));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.open();
    }, base + jitter);
  }

  private clearHeartbeat(): void {
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.watchdogTimer = null;
    this.pingTimer = null;
  }

  private startHeartbeat(): void {
    this.clearHeartbeat();
    this.pingTimer = setInterval(() => {
      this.send({ v: 1, type: "ping" });
    }, 20_000);
    this.watchdogTimer = setInterval(() => {
      const last = this.state.lastMessageAt ?? this.stateSince;
      if (this.ws && this.ws.readyState === WebSocket.OPEN && Date.now() - last > 15_000) {
        // 15s silent = two missed heartbeats; force reconnect.
        try {
          this.ws.close();
        } catch {
          // ignore
        }
      }
    }, 3000);
  }

  private send(msg: WsClientMessage): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(msg));
      } catch {
        // ignore; close handler reconnects
      }
    }
  }

  disconnect(): void {
    this.intentionalClose = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.clearHeartbeat();
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.ws = null;
    this.setConnection("disconnected");
  }

  /* ---------- desired subscription state (resent after every reconnect) ---------- */

  setFocus(instrumentId: string | null, interval: Interval): void {
    const changedInstrument = instrumentId !== this.focusInstrumentId;
    const changedInterval = interval !== this.interval;
    const prev = this.focusInstrumentId;
    this.focusInstrumentId = instrumentId;
    this.interval = interval;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || this.status !== "connected") return;
    if (!instrumentId) {
      if (prev) this.send({ v: 1, type: "unsubscribe", id: `unsub-${Date.now()}`, instrumentId: prev });
      return;
    }
    if (changedInstrument) {
      this.send({ v: 1, type: "subscribe", id: `sub-${instrumentId}-${Date.now()}`, instrumentId, interval, channels: this.channels });
    } else if (changedInterval) {
      this.send({ v: 1, type: "set_interval", id: `int-${interval}-${Date.now()}`, interval });
    }
  }

  setInterval(interval: Interval): void {
    if (this.interval === interval) return;
    this.interval = interval;
    this.send({ v: 1, type: "set_interval", id: `int-${interval}-${Date.now()}`, interval });
  }

  setWatchlist(instrumentIds: string[]): void {
    this.watchlist = [...instrumentIds];
    this.send({ v: 1, type: "set_watchlist", id: `wl-${Date.now()}`, instrumentIds: this.watchlist.slice(0, 50) });
  }

  requestResync(instrumentId: string, reason: string): void {
    const notice = "Resynced";
    this.setState({ resyncNotice: notice }, true);
    this.emit("resync", { instrumentId, reason });
    setTimeout(() => {
      if (this.state.resyncNotice === notice) this.setState({ resyncNotice: null }, true);
    }, 2500);
  }

  private handleRawMessage(data: unknown): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(String(data));
    } catch {
      return;
    }
    const frames = Array.isArray(parsed) ? parsed : [parsed];
    for (const f of frames) this.handleFrame(f as WsServerMessage);
  }

  private handleFrame(frame: WsServerMessage): void {
    const now = Date.now();
    if (frame.type === "hello") {
      if (this.helloTimeout) clearTimeout(this.helloTimeout);
      this.reconnectAttempts = 0;
      const wasConnected = this.connectedOnce;
      this.connectedOnce = true;
      if (this.watchlist.length) this.send({ v: 1, type: "set_watchlist", id: `wl-reset-${now}`, instrumentIds: this.watchlist.slice(0, 50) });
      if (this.focusInstrumentId) {
        this.lastSeq.delete(this.focusInstrumentId);
        this.send({ v: 1, type: "subscribe", id: `sub-reset-${now}`, instrumentId: this.focusInstrumentId, interval: this.interval, channels: this.channels });
      }
      this.setState({ lastMessageAt: now, lastError: null, reconnects: wasConnected ? this.state.reconnects + 1 : this.state.reconnects }, true);
      this.status = "connected";
      this.stateSince = now;
      this.setState({ connection: "connected", connectionSince: now }, true);
      this.startHeartbeat();
      this.emit("hello", frame);
      this.emit("reconnected", frame);
      return;
    }
    this.setState({ lastMessageAt: now });
    switch (frame.type) {
      case "subscribed": {
        this.lastSeq.set(frame.data.instrumentId, frame.data.lastSeq);
        this.emit("subscribed", frame.data);
        break;
      }
      case "heartbeat": {
        this.emit("heartbeat", frame);
        break;
      }
      case "error": {
        const msg = `${frame.data.message}${frame.data.code ? ` (${frame.data.code})` : ""}`;
        this.setState({ lastError: msg }, true);
        this.emit("frame_error", frame.data);
        break;
      }
      case "resync_required": {
        this.requestResync(frame.data.instrumentId, frame.data.reason);
        break;
      }
      case "quote": {
        if (this.checkSeq(frame.data.instrumentId, frame.seq)) {
          this.setState({ quotes: { ...this.state.quotes, [frame.data.instrumentId]: frame.data } });
          this.emit("quote", frame.data);
        }
        break;
      }
      case "bar_update": {
        if (this.checkSeq(frame.data.instrumentId, frame.seq)) this.emit("bar_update", frame.data);
        break;
      }
      case "bar_close": {
        if (this.checkSeq(frame.data.instrumentId, frame.seq)) this.emit("bar_close", frame.data);
        break;
      }
      case "bar_correction": {
        if (this.checkSeq(frame.data.instrumentId, frame.seq)) this.emit("bar_correction", frame.data);
        break;
      }
      case "indicators": {
        if (this.checkSeq(frame.data.instrumentId, frame.seq)) {
          const key = `${frame.data.instrumentId}|${frame.data.interval}`;
          this.setState({ indicators: { ...this.state.indicators, [key]: frame.data } });
          this.emit("indicators", frame.data);
        }
        break;
      }
      case "forecast": {
        if (this.checkSeq(frame.data.instrumentId, frame.seq)) {
          const key = `${frame.data.instrumentId}|${frame.data.interval}`;
          const byH = { ...(this.state.forecasts[key] ?? {}), [frame.data.horizonMinutes]: frame.data };
          this.setState({ forecasts: { ...this.state.forecasts, [key]: byH } });
          this.emit("forecast", frame.data);
        }
        break;
      }
      case "session": {
        if (frame.seq != null) {
          if (!this.checkSeq(frame.data.instrumentId, frame.seq)) break;
        }
        this.setState({ sessions: { ...this.state.sessions, [frame.data.instrumentId]: frame.data } });
        this.emit("session", frame.data);
        break;
      }
      case "watchlist_quotes": {
        const next = { ...this.state.watchlistQuotes };
        for (const q of frame.data.quotes) next[q.instrumentId] = q;
        this.setState({ watchlistQuotes: next });
        this.emit("watchlist_quotes", frame.data.quotes);
        break;
      }
      case "alert_event": {
        this.setState({ alertEvents: [frame.data, ...this.state.alertEvents].slice(0, 100), lastAlertEventAt: now });
        this.emit("alert_event", frame.data);
        break;
      }
    }
  }

  /** Returns false when a sequence gap was detected (frame should be dropped and REST resync performed). */
  private checkSeq(instrumentId: string, seq: number | undefined): boolean {
    if (seq == null) return true;
    const expected = (this.lastSeq.get(instrumentId) ?? 0) + 1;
    if (seq < expected) return false; // duplicate / stale frame
    if (seq > expected) {
      this.lastSeq.set(instrumentId, seq);
      this.requestResync(instrumentId, `seq_gap expected ${expected} got ${seq}`);
      return false;
    }
    this.lastSeq.set(instrumentId, seq);
    return true;
  }
}

export const marketClient = new MarketClient();

/** Buffer helper for merging REST bars with live WS frames received during the fetch. */
export function mergeBars(rest: Bar[], buffered: Array<{ type: "bar_update" | "bar_close" | "bar_correction"; bar: Bar }>): Bar[] {
  const map = new Map<number, Bar>();
  for (const b of rest) map.set(b.t, { ...b });
  for (const ev of buffered) {
    const existing = map.get(ev.bar.t);
    if (!existing) {
      // Frame for a bar newer than REST history: include forming bars only if not older than coverage.
      if (rest.length === 0 || ev.bar.t >= rest[0]!.t) map.set(ev.bar.t, { ...ev.bar });
      continue;
    }
    if (ev.type === "bar_close" || ev.bar.isClosed) {
      map.set(ev.bar.t, { ...ev.bar, isClosed: true });
    } else if (ev.type === "bar_correction") {
      map.set(ev.bar.t, { ...ev.bar });
    } else {
      map.set(ev.bar.t, { ...ev.bar, isClosed: false });
    }
  }
  return [...map.values()].sort((a, b) => a.t - b.t);
}
