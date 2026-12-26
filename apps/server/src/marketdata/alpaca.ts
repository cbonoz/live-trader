import { INTERVAL_MS } from "@livetrader/contracts";
import type { AssetClass, Bar, DataFreshness, Instrument, Interval, ProviderEntitlement, ProviderStatus, Quote } from "@livetrader/contracts";
import { equitySessionAt } from "../calendar/marketCalendar";
import type { BarRequest, MarketDataProvider, MarketEvent } from "./types";

const CRYPTO_CATALOG: Instrument[] = [
  { id: "crypto_spot:BTC-USD", symbol: "BTC-USD", name: "Bitcoin / U.S. Dollar", assetClass: "crypto_spot", exchange: "Alpaca Crypto", currency: "USD", timezone: "UTC", tickSize: 0.01, tradable: true },
  { id: "crypto_spot:ETH-USD", symbol: "ETH-USD", name: "Ethereum / U.S. Dollar", assetClass: "crypto_spot", exchange: "Alpaca Crypto", currency: "USD", timezone: "UTC", tickSize: 0.01, tradable: true },
  { id: "crypto_spot:SOL-USD", symbol: "SOL-USD", name: "Solana / U.S. Dollar", assetClass: "crypto_spot", exchange: "Alpaca Crypto", currency: "USD", timezone: "UTC", tickSize: 0.01, tradable: true },
  { id: "crypto_spot:LTC-USD", symbol: "LTC-USD", name: "Litecoin / U.S. Dollar", assetClass: "crypto_spot", exchange: "Alpaca Crypto", currency: "USD", timezone: "UTC", tickSize: 0.01, tradable: true },
  { id: "crypto_spot:BCH-USD", symbol: "BCH-USD", name: "Bitcoin Cash / U.S. Dollar", assetClass: "crypto_spot", exchange: "Alpaca Crypto", currency: "USD", timezone: "UTC", tickSize: 0.01, tradable: true },
  { id: "crypto_spot:LINK-USD", symbol: "LINK-USD", name: "Chainlink / U.S. Dollar", assetClass: "crypto_spot", exchange: "Alpaca Crypto", currency: "USD", timezone: "UTC", tickSize: 0.001, tradable: true },
  { id: "crypto_spot:AVAX-USD", symbol: "AVAX-USD", name: "Avalanche / U.S. Dollar", assetClass: "crypto_spot", exchange: "Alpaca Crypto", currency: "USD", timezone: "UTC", tickSize: 0.001, tradable: true },
  { id: "crypto_spot:DOGE-USD", symbol: "DOGE-USD", name: "Dogecoin / U.S. Dollar", assetClass: "crypto_spot", exchange: "Alpaca Crypto", currency: "USD", timezone: "UTC", tickSize: 0.0001, tradable: true },
];
const CRYPTO_BY_ID = new Map(CRYPTO_CATALOG.map((c) => [c.id, c]));

interface AlpacaAsset {
  id: string;
  class: string;
  exchange: string;
  symbol: string;
  name: string;
  status: string;
  tradable: boolean;
  shortable?: boolean;
  fractionable?: boolean;
}

interface AlpacaBar {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  vw?: number;
  n?: number;
}

interface AlpacaSnapshot {
  latestTrade?: { t: string; p: number; s: number };
  latestQuote?: { t: string; bp: number; bs: number; ap: number; as: number };
  minuteBar?: AlpacaBar;
  dailyBar?: AlpacaBar;
  prevDailyBar?: AlpacaBar;
}

export interface AlpacaProviderOptions {
  apiKey: string;
  apiSecret: string;
  tradingBase?: string;
  dataBase?: string;
  fetchImpl?: typeof fetch;
  WebSocketImpl?: typeof WebSocket;
  feed?: "iex" | "sip";
}

const TF: Record<Interval, string> = {
  "1m": "1Min",
  "5m": "5Min",
  "15m": "15Min",
  "1h": "1Hour",
  "1d": "1Day",
};

function toAlpacaCrypto(symbol: string): string {
  return symbol.replace("-", "/");
}
function fromAlpacaCrypto(symbol: string): string {
  return symbol.replace("/", "-");
}

function safeErrorText(status: number, body: string): string {
  const trimmed = body.slice(0, 300).replace(/APCA-API-[A-Z-]+"[^"]*"/g, "redacted");
  return `Alpaca market data error ${status}: ${trimmed}`;
}

export class AlpacaProvider implements MarketDataProvider {
  readonly id = "alpaca";
  readonly freshness: DataFreshness = "live";
  readonly entitlement: ProviderEntitlement;
  private readonly opts: Required<Omit<AlpacaProviderOptions, "feed">> & { feed: "iex" | "sip" };
  private handlers = new Set<(event: MarketEvent) => void>();
  private stocksCache: Instrument[] = [];
  private stocksLoadedAt = 0;
  private subscriptions = new Set<string>();
  private stockSub = new Set<string>();
  private cryptoSub = new Set<string>();
  private stocksWs: WebSocket | null = null;
  private cryptoWs: WebSocket | null = null;
  private stocksAuth = false;
  private cryptoAuth = false;
  private reconnectTimers: Array<ReturnType<typeof setTimeout>> = [];
  private reconnectAttempts = 0;
  private reconnects = 0;
  private connected = false;
  private closed = false;
  private lastMessageAt: number | null = null;
  private lastError: string | null = null;
  private subscriptionsDirty = true;
  private stockConnectScheduled = false;
  private cryptoConnectScheduled = false;
  private closedFlag: boolean;

  constructor(opts: AlpacaProviderOptions) {
    if (!opts.apiKey || !opts.apiSecret) throw new Error("AlpacaProvider requires apiKey and apiSecret");
    this.opts = {
      apiKey: opts.apiKey,
      apiSecret: opts.apiSecret,
      tradingBase: (opts.tradingBase ?? "https://paper-api.alpaca.markets/v2").replace(/\/$/, ""),
      dataBase: (opts.dataBase ?? "https://data.alpaca.markets").replace(/\/$/, ""),
      fetchImpl: opts.fetchImpl ?? fetch,
      WebSocketImpl: opts.WebSocketImpl ?? WebSocket,
      feed: opts.feed ?? "iex",
    };
    this.closedFlag = false;
    const realtimeConsolidated = this.opts.feed === "sip";
    this.entitlement = {
      providerId: "alpaca",
      name: "Alpaca Market Data (Basic)",
      feedLabel: realtimeConsolidated ? "Real-time · SIP (all US exchanges)" : "Real-time · IEX only",
      realtime: true,
      consolidated: realtimeConsolidated,
      delayMinutes: 0,
      exchanges: realtimeConsolidated ? "All US stock exchanges (SIP)" : "IEX (single venue)",
      extendedHours: false,
      crypto: true,
      maxWsSymbols: realtimeConsolidated ? null : 30,
      freshness: "live",
      attribution: "Market data by Alpaca. IEX feed on the Basic plan; crypto data by Alpaca.",
      limitations: realtimeConsolidated
        ? ["Options data not enabled in this adapter."]
        : [
            "Equity quotes/trades/bars are IEX-only (one venue, not consolidated NBBO).",
            "Volume and VWAP reflect IEX prints only — not consolidated tape volume.",
            "Real-time SIP requires Alpaca Algo Trader Plus; the SIP stream was rejected on this plan.",
            "Stock WebSocket limited to 30 symbols on Basic.",
            "Extended-hours prints are not shown in v1.",
          ],
    };
  }

  async init(): Promise<void> {
    this.closed = false;
    // Warm the asset catalog; failures are non-fatal until a request needs it.
    try {
      await this.getAssets();
    } catch (e) {
      this.lastError = e instanceof Error ? e.message : String(e);
    }
  }

  now(): number {
    return Date.now();
  }

  private headers(): Record<string, string> {
    return {
      "APCA-API-KEY-ID": this.opts.apiKey,
      "APCA-API-SECRET-KEY": this.opts.apiSecret,
      Accept: "application/json",
    };
  }

  private async fetchJson<T>(url: string): Promise<T> {
    let res: Response;
    try {
      res = await this.opts.fetchImpl(url, { headers: this.headers(), signal: AbortSignal.timeout(15_000) });
    } catch (e) {
      throw new Error(`Alpaca request failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(safeErrorText(res.status, text));
    }
    return (await res.json()) as T;
  }

  private async getAssets(): Promise<Instrument[]> {
    const now = Date.now();
    if (this.stocksCache.length && now - this.stocksLoadedAt < 10 * 60_000) return this.stocksCache;
    const assets = await this.fetchJson<AlpacaAsset[]>(`${this.opts.tradingBase}/assets?status=active&asset_class=us_equity`);
    this.stocksCache = assets
      .filter((a) => a.status === "active" && a.tradable && a.symbol && !a.symbol.includes(".") && a.symbol.length <= 10)
      .map((a) => ({
        id: `us_equity:${a.symbol}`,
        symbol: a.symbol,
        name: a.name || a.symbol,
        assetClass: "us_equity" as const,
        exchange: a.exchange || "US",
        currency: "USD",
        timezone: "America/New_York",
        tickSize: 0.01,
        tradable: true,
      }));
    this.stocksLoadedAt = now;
    return this.stocksCache;
  }

  async listInstruments(): Promise<Instrument[]> {
    const stocks = await this.getAssets();
    return [...stocks, ...CRYPTO_CATALOG];
  }

  async getInstrument(id: string): Promise<Instrument | null> {
    if (id.startsWith("crypto_spot:")) {
      return CRYPTO_BY_ID.get(id) ?? this.makeCryptoInstrument(id);
    }
    const asset = await this.getAssets();
    const found = asset.find((a) => a.id === id);
    if (found) return found;
    // Fallback: allow a well-formed symbol even if asset lookup is temporarily stale (catalog fetch failure).
    const symbol = id.replace("us_equity:", "");
    if (!/^[A-Z][A-Z0-9\-]{0,9}$/.test(symbol)) return null;
    return { id: `us_equity:${symbol}`, symbol, name: symbol, assetClass: "us_equity", exchange: "US", currency: "USD", timezone: "America/New_York", tickSize: 0.01, tradable: true };
  }

  private makeCryptoInstrument(id: string): Instrument | null {
    if (!id.startsWith("crypto_spot:")) return null;
    const symbol = id.slice("crypto_spot:".length);
    if (!/^[A-Z0-9]{2,10}-USD$/.test(symbol)) return null;
    return { id, symbol, name: `${symbol.replace("-USD", "")} / U.S. Dollar`, assetClass: "crypto_spot", exchange: "Alpaca Crypto", currency: "USD", timezone: "UTC", tickSize: 0.01, tradable: true };
  }

  async searchInstruments(query: string, assetClass?: AssetClass, limit = 20): Promise<Instrument[]> {
    const q = query.trim().toLowerCase();
    let pool: Instrument[];
    if (q && q.includes("-")) {
      // Likely crypto pair
      const sym = q.toUpperCase();
      pool = CRYPTO_CATALOG.filter((c) => c.symbol.toLowerCase().startsWith(sym) || c.name.toLowerCase().includes(q));
      if (!assetClass || assetClass === "crypto_spot") {
        if (!pool.length && /^[A-Z0-9]{2,10}-USD$/.test(sym)) {
          const extra = this.makeCryptoInstrument(`crypto_spot:${sym}`);
          if (extra) pool = [extra];
        }
      } else pool = [];
    } else {
      const stocks = await this.getAssets();
      const cryptoMatches = CRYPTO_CATALOG.filter((c) => !q || c.symbol.toLowerCase().includes(q) || c.name.toLowerCase().includes(q));
      const stockMatches = stocks.filter((s) => !q || s.symbol.toLowerCase().includes(q) || s.name.toLowerCase().includes(q));
      pool = [...(!assetClass || assetClass === "us_equity" ? stockMatches : []), ...(!assetClass || assetClass === "crypto_spot" ? cryptoMatches : [])];
    }
    const stockFiltered = assetClass === "crypto_spot" ? [] : pool.filter((p) => p.assetClass === "us_equity");
    const cryptoFiltered = assetClass === "us_equity" ? [] : pool.filter((p) => p.assetClass === "crypto_spot");
    const rank = (p: Instrument) => (q && p.symbol.toLowerCase() === q ? 0 : q && p.symbol.toLowerCase().startsWith(q) ? 1 : 2);
    stockFiltered.sort((a, b) => rank(a) - rank(b) || a.symbol.localeCompare(b.symbol));
    cryptoFiltered.sort((a, b) => rank(a) - rank(b));
    return [...stockFiltered, ...cryptoFiltered].slice(0, limit);
  }

  private iso(ts: number | undefined, fallback: number): string {
    return new Date(ts ?? fallback).toISOString();
  }

  async getBars(req: BarRequest): Promise<Bar[]> {
    const inst = await this.getInstrument(req.instrumentId);
    if (!inst) return [];
    const now = this.now();
    const limit = Math.min(20_000, Math.max(1, req.limit ?? 1000));
    const interval = req.interval;
    const end = req.to ?? now;
    const start = req.from ?? end - Math.max(INTERVAL_MS[interval] * limit * 2, 5 * 86_400_000);
    if (inst.assetClass === "crypto_spot") {
      const symbol = toAlpacaCrypto(inst.symbol);
      const out: Bar[] = [];
      let pageToken: string | undefined;
      for (let page = 0; page < 4 && out.length < limit; page++) {
        const params = new URLSearchParams({ symbols: symbol, timeframe: TF[interval], start: this.iso(start, now), end: this.iso(end, now), limit: String(Math.min(limit, 10_000)) });
        if (pageToken) params.set("page_token", pageToken);
        const json = await this.fetchJson<{ bars?: Record<string, AlpacaBar[]>; next_page_token?: string }>(`${this.opts.dataBase}/v1beta3/crypto/us/bars?${params.toString()}`);
        const rows = json.bars?.[symbol] ?? [];
        for (const b of rows) {
          out.push({
            instrumentId: inst.id,
            interval,
            t: Date.parse(b.t),
            o: b.o,
            h: b.h,
            l: b.l,
            c: b.c,
            v: b.v,
            session: "all",
            isClosed: true,
          });
        }
        pageToken = json.next_page_token;
        if (!pageToken) break;
      }
      return out.sort((a, b) => a.t - b.t).slice(-limit);
    }
    const out: Bar[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 4 && out.length < limit; page++) {
      const params = new URLSearchParams({
        timeframe: TF[interval],
        start: this.iso(start, now),
        end: this.iso(end, now),
        limit: String(Math.min(limit - out.length, 10_000)),
        adjustment: interval === "1d" ? "split" : "raw",
        feed: this.opts.feed,
        sort: "asc",
      });
      if (pageToken) params.set("page_token", pageToken);
      const json = await this.fetchJson<{ bars?: AlpacaBar[]; next_page_token?: string }>(`${this.opts.dataBase}/v2/stocks/${encodeURIComponent(inst.symbol)}/bars?${params.toString()}`);
      const rows = json.bars ?? [];
      for (const b of rows) {
        out.push({
          instrumentId: inst.id,
          interval,
          t: Date.parse(b.t),
          o: b.o,
          h: b.h,
          l: b.l,
          c: b.c,
          v: b.v,
          session: "regular",
          isClosed: true,
        });
      }
      pageToken = json.next_page_token;
      if (!pageToken || !rows.length) break;
    }
    return out.sort((a, b) => a.t - b.t).slice(-limit);
  }

  async getSnapshot(instrumentId: string): Promise<Quote | null> {
    const inst = await this.getInstrument(instrumentId);
    if (!inst) return null;
    const now = this.now();
    if (inst.assetClass === "crypto_spot") {
      const symbol = toAlpacaCrypto(inst.symbol);
      const json = await this.fetchJson<{ snapshots?: Record<string, AlpacaSnapshot> }>(`${this.opts.dataBase}/v1beta3/crypto/us/snapshots?symbols=${encodeURIComponent(symbol)}`);
      const s = json.snapshots?.[symbol];
      if (!s) return null;
      const last = s.latestTrade?.p ?? s.minuteBar?.c ?? s.dailyBar?.c ?? 0;
      if (!last) return null;
      const prevClose = s.prevDailyBar?.c ?? last;
      const change = last - prevClose;
      return {
        instrumentId: inst.id,
        ts: s.latestTrade?.t ? Date.parse(s.latestTrade.t) : now,
        receivedAt: now,
        last,
        ...(s.latestQuote ? { bid: s.latestQuote.bp || undefined, ask: s.latestQuote.ap || undefined, bidSize: s.latestQuote.bs, askSize: s.latestQuote.as } : {}),
        open: s.dailyBar?.o ?? s.minuteBar?.o ?? last,
        high: s.dailyBar?.h ?? s.minuteBar?.h ?? last,
        low: s.dailyBar?.l ?? s.minuteBar?.l ?? last,
        prevClose,
        volume: s.dailyBar?.v ?? 0,
        change,
        changePct: prevClose > 0 ? (change / prevClose) * 100 : 0,
        freshness: "live",
        marketStatus: "open",
      };
    }
    const json = await this.fetchJson<{ symbol?: string; latestTrade?: AlpacaSnapshot["latestTrade"]; latestQuote?: AlpacaSnapshot["latestQuote"]; minuteBar?: AlpacaBar; dailyBar?: AlpacaBar; prevDailyBar?: AlpacaBar }>(
      `${this.opts.dataBase}/v2/stocks/${encodeURIComponent(inst.symbol)}/snapshot?feed=${this.opts.feed}`,
    );
    const last = json.latestTrade?.p ?? json.minuteBar?.c ?? json.dailyBar?.c ?? 0;
    if (!last) return null;
    const prevClose = json.prevDailyBar?.c ?? json.dailyBar?.o ?? last;
    const change = last - prevClose;
    const session = equitySessionAt(now, false);
    return {
      instrumentId: inst.id,
      ts: json.latestTrade?.t ? Date.parse(json.latestTrade.t) : now,
      receivedAt: now,
      last,
      ...(json.latestQuote ? { bid: json.latestQuote.bp || undefined, ask: json.latestQuote.ap || undefined, bidSize: json.latestQuote.bs, askSize: json.latestQuote.as } : {}),
      open: json.dailyBar?.o ?? json.minuteBar?.o ?? last,
      high: json.dailyBar?.h ?? json.minuteBar?.h ?? last,
      low: json.dailyBar?.l ?? json.minuteBar?.l ?? last,
      prevClose,
      volume: json.dailyBar?.v ?? 0,
      change,
      changePct: prevClose > 0 ? (change / prevClose) * 100 : 0,
      freshness: "live",
      marketStatus: session.marketStatus,
    };
  }

  /* ---------------- WebSocket streaming ---------------- */

  private emit(event: MarketEvent): void {
    for (const h of this.handlers) {
      try {
        h(event);
      } catch {
        // ignore listener errors
      }
    }
  }

  private emitStatus(): void {
    this.emit({ type: "status", status: this.getStatus() });
  }

  private wsSend(ws: WebSocket | null, payload: unknown): void {
    if (!ws) return;
    try {
      if (ws.readyState === 1) ws.send(JSON.stringify(payload));
    } catch {
      // ignore; reconnect logic handles drops
    }
  }

  private scheduleReconnect(kind: "stocks" | "crypto"): void {
    if (this.closed || this.closedFlag) return;
    const hasSubs = kind === "stocks" ? this.stockSub.size > 0 : this.cryptoSub.size > 0;
    if (!hasSubs) return;
    if (kind === "stocks") {
      if (this.stockConnectScheduled) return;
      this.stockConnectScheduled = true;
    } else {
      if (this.cryptoConnectScheduled) return;
      this.cryptoConnectScheduled = true;
    }
    const attempt = Math.min(5, ++this.reconnectAttempts);
    const delay = Math.min(15_000, 500 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
    const timer = setTimeout(() => {
      if (kind === "stocks") this.stockConnectScheduled = false;
      else this.cryptoConnectScheduled = false;
      if (this.closed) return;
      this.reconnects++;
      if (kind === "stocks") this.connectStocks();
      else this.connectCrypto();
    }, delay);
    if (typeof timer === "object" && "unref" in timer) timer.unref();
    this.reconnectTimers.push(timer);
  }

  private connectStocks(): void {
    if (this.closed || this.stocksWs) return;
    const ws = new this.opts.WebSocketImpl("wss://stream.data.alpaca.markets/v2/iex");
    this.stocksWs = ws;
    this.stocksAuth = false;
    ws.onopen = () => {
      this.wsSend(ws, { action: "auth", key: this.opts.apiKey, secret: this.opts.apiSecret });
    };
    ws.onmessage = (ev) => {
      this.handleStocksMessage(String(ev.data));
    };
    ws.onclose = () => {
      if (this.stocksWs === ws) {
        this.stocksWs = null;
        this.stocksAuth = false;
        this.updateConnected();
      }
      this.scheduleReconnect("stocks");
    };
    ws.onerror = () => {
      this.lastError = "Alpaca stock stream connection error";
      this.emitStatus();
    };
  }

  private handleStocksMessage(raw: string): void {
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    const messages = Array.isArray(data) ? data : [data];
    for (const m of messages as Array<Record<string, unknown>>) {
      const T = String(m.T ?? "");
      if (T === "success") {
        const msg = String(m.msg ?? "");
        if (msg === "connected") continue;
        if (msg === "authenticated") {
          this.stocksAuth = true;
          this.reconnectAttempts = 0;
          this.lastError = null;
          this.updateConnected();
          this.sendStockSubscription(this.stocksWs);
        } else if (msg === "subscribed") {
          this.emitStatus();
        }
        continue;
      }
      if (T === "subscription") continue;
      if (T === "error") {
        this.lastError = `Alpaca stream error ${String(m.code ?? "")}: ${String(m.msg ?? "").slice(0, 200)}`;
        this.emitStatus();
        continue;
      }
      const S = typeof m.S === "string" ? m.S : "";
      const instId = `us_equity:${S}`;
      if (!this.stockSub.has(instId)) continue;
      const tRaw = typeof m.t === "string" ? Date.parse(m.t) : NaN;
      if (!Number.isFinite(tRaw)) continue;
      this.lastMessageAt = Date.now();
      if (T === "t") {
        const price = Number(m.p);
        const size = Number(m.s);
        if (price > 0 && size >= 0) {
          this.emit({ type: "trade", tick: { instrumentId: instId, ts: tRaw, price, size, id: m.i != null ? String(m.i) : undefined } });
        }
      } else if (T === "q") {
        const bid = Number(m.bp);
        const ask = Number(m.ap);
        if ((bid > 0 || ask > 0) && tRaw <= Date.now()) {
          this.emit({
            type: "quote",
            tick: {
              instrumentId: instId,
              ts: tRaw,
              ...(bid > 0 ? { bid, bidSize: Number(m.bs) || 0 } : {}),
              ...(ask > 0 ? { ask, askSize: Number(m.as) || 0 } : {}),
            },
          });
        }
      }
    }
  }

  private sendStockSubscription(ws: WebSocket | null): void {
    if (!ws || !this.stocksAuth) return;
    const symbols = [...this.stockSub].map((id) => id.slice("us_equity:".length)).slice(0, this.entitlement.maxWsSymbols ?? 30);
    this.wsSend(ws, { action: "subscribe", trades: symbols, quotes: symbols });
  }

  private connectCrypto(): void {
    if (this.closed || this.cryptoWs) return;
    const ws = new this.opts.WebSocketImpl("wss://stream.data.alpaca.markets/v1beta3/crypto/us");
    this.cryptoWs = ws;
    this.cryptoAuth = false;
    ws.onopen = () => {
      this.wsSend(ws, { action: "auth", key: this.opts.apiKey, secret: this.opts.apiSecret });
    };
    ws.onmessage = (ev) => this.handleCryptoMessage(String(ev.data));
    ws.onclose = () => {
      if (this.cryptoWs === ws) {
        this.cryptoWs = null;
        this.cryptoAuth = false;
        this.updateConnected();
      }
      this.scheduleReconnect("crypto");
    };
    ws.onerror = () => {
      this.lastError = "Alpaca crypto stream connection error";
      this.emitStatus();
    };
  }

  private handleCryptoMessage(raw: string): void {
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      return;
    }
    const messages = Array.isArray(data) ? data : [data];
    for (const m of messages as Array<Record<string, unknown>>) {
      const T = String(m.T ?? "");
      if (T === "success") {
        const msg = String(m.msg ?? "");
        if (msg === "authenticated") {
          this.cryptoAuth = true;
          this.reconnectAttempts = 0;
          this.updateConnected();
          this.sendCryptoSubscription(this.cryptoWs);
        }
        continue;
      }
      if (T === "subscription") continue;
      if (T === "error") {
        this.lastError = `Alpaca crypto stream error ${String(m.code ?? "")}: ${String(m.msg ?? "").slice(0, 200)}`;
        this.emitStatus();
        continue;
      }
      const S = typeof m.S === "string" ? m.S : "";
      const instId = `crypto_spot:${fromAlpacaCrypto(S)}`;
      if (!this.cryptoSub.has(instId)) continue;
      const tRaw = typeof m.t === "string" ? Date.parse(m.t) : NaN;
      if (!Number.isFinite(tRaw)) continue;
      this.lastMessageAt = Date.now();
      if (T === "t") {
        const price = Number(m.p);
        const size = Number(m.s);
        if (price > 0 && size >= 0) {
          this.emit({ type: "trade", tick: { instrumentId: instId, ts: tRaw, price, size, id: m.i != null ? String(m.i) : undefined } });
        }
      } else if (T === "q") {
        const bid = Number(m.bp);
        const ask = Number(m.ap);
        if (bid > 0 || ask > 0) {
          this.emit({
            type: "quote",
            tick: {
              instrumentId: instId,
              ts: tRaw,
              ...(bid > 0 ? { bid, bidSize: Number(m.bs) || 0 } : {}),
              ...(ask > 0 ? { ask, askSize: Number(m.as) || 0 } : {}),
            },
          });
        }
      }
    }
  }

  private sendCryptoSubscription(ws: WebSocket | null): void {
    if (!ws || !this.cryptoAuth) return;
    const symbols = [...this.cryptoSub].map((id) => toAlpacaCrypto(id.slice("crypto_spot:".length)));
    this.wsSend(ws, { action: "subscribe", trades: symbols, quotes: symbols });
  }

  private updateConnected(): void {
    this.connected = Boolean((this.stocksAuth && this.stockSub.size) || (this.cryptoAuth && this.cryptoSub.size));
    this.emitStatus();
  }

  async setSubscriptions(instrumentIds: string[]): Promise<void> {
    const valid = new Set(instrumentIds);
    this.subscriptions = valid;
    const nextStocks = new Set<string>();
    const nextCrypto = new Set<string>();
    for (const id of instrumentIds) {
      if (id.startsWith("us_equity:")) {
        if (nextStocks.size < (this.entitlement.maxWsSymbols ?? 30)) nextStocks.add(id);
      } else if (id.startsWith("crypto_spot:")) nextCrypto.add(id);
    }
    // Unsubscribe removed stocks on the live socket
    const removedStocks = [...this.stockSub].filter((id) => !nextStocks.has(id)).map((id) => id.slice("us_equity:".length));
    const addedStocks = [...nextStocks].filter((id) => !this.stockSub.has(id)).map((id) => id.slice("us_equity:".length));
    const removedCrypto = [...this.cryptoSub].filter((id) => !nextCrypto.has(id)).map((id) => toAlpacaCrypto(id.slice("crypto_spot:".length)));
    const addedCrypto = [...nextCrypto].filter((id) => !this.cryptoSub.has(id)).map((id) => toAlpacaCrypto(id.slice("crypto_spot:".length)));
    this.stockSub = nextStocks;
    this.cryptoSub = nextCrypto;
    if ((removedStocks.length || addedStocks.length) && this.stocksAuth) {
      if (removedStocks.length) this.wsSend(this.stocksWs, { action: "unsubscribe", trades: removedStocks, quotes: removedStocks });
      if (addedStocks.length) this.wsSend(this.stocksWs, { action: "subscribe", trades: addedStocks, quotes: addedStocks });
    }
    if ((removedCrypto.length || addedCrypto.length) && this.cryptoAuth) {
      if (removedCrypto.length) this.wsSend(this.cryptoWs, { action: "unsubscribe", trades: removedCrypto, quotes: removedCrypto });
      if (addedCrypto.length) this.wsSend(this.cryptoWs, { action: "subscribe", trades: addedCrypto, quotes: addedCrypto });
    }
    if (nextStocks.size > 0 && !this.stocksWs) this.connectStocks();
    if (nextCrypto.size > 0 && !this.cryptoWs) this.connectCrypto();
    if (nextStocks.size === 0 && this.stocksWs) {
      try {
        this.stocksWs.close();
      } catch {
        // ignore
      }
    }
    if (nextCrypto.size === 0 && this.cryptoWs) {
      try {
        this.cryptoWs.close();
      } catch {
        // ignore
      }
    }
    this.subscriptionsDirty = false;
    this.updateConnected();
  }

  onEvent(handler: (event: MarketEvent) => void): () => void {
    this.handlers.add(handler);
    return () => this.handlers.delete(handler);
  }

  getStatus(): ProviderStatus {
    return {
      providerId: this.id,
      connected: this.connected,
      feedLabel: this.entitlement.feedLabel,
      freshness: "live",
      lastMessageAt: this.lastMessageAt,
      lastError: this.lastError,
      reconnects: this.reconnects,
      subscribedSymbols: [...this.subscriptions],
      entitlement: this.entitlement,
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const t of this.reconnectTimers) clearTimeout(t);
    this.reconnectTimers = [];
    for (const ws of [this.stocksWs, this.cryptoWs]) {
      if (!ws) continue;
      try {
        ws.onclose = null;
        ws.close();
      } catch {
        // ignore
      }
    }
    this.stocksWs = null;
    this.cryptoWs = null;
    this.handlers.clear();
  }
}
