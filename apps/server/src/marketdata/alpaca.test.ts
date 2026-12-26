import { describe, expect, test } from "bun:test";
import { AlpacaProvider } from "./alpaca";
import type { MarketEvent } from "./types";

class FakeSocket {
  static instances: FakeSocket[] = [];
  url: string;
  readyState = 0;
  sent: any[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
    this.readyState = 3;
  }
  simulateOpen() {
    this.readyState = 1;
    this.onopen?.();
  }
  simulateMessage(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
  simulateClose() {
    this.readyState = 3;
    this.onclose?.();
  }
}

function makeFetch(routes: Array<{ match: (url: string) => boolean; body: unknown }>) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, headers });
    for (const r of routes) {
      if (r.match(url)) {
        return new Response(JSON.stringify(r.body), { status: 200, headers: { "content-type": "application/json" } });
      }
    }
    return new Response(JSON.stringify({ message: "not found" }), { status: 404 });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const ASSETS = [
  { id: "a1", class: "us_equity", exchange: "ARCA", symbol: "SPY", name: "SPDR S&P 500 ETF Trust", status: "active", tradable: true },
  { id: "a2", class: "us_equity", exchange: "NASDAQ", symbol: "QQQ", name: "Invesco QQQ Trust", status: "active", tradable: true },
  { id: "a3", class: "us_equity", exchange: "OTC", symbol: "BAD.X", name: "Bad Dot", status: "active", tradable: true },
];

const STOCK_BARS = {
  bars: [
    { t: "2026-12-24T14:30:00Z", o: 736.6, h: 736.71, l: 736.31, c: 736.6, v: 8422, vw: 736.54, n: 133 },
    { t: "2026-12-24T14:31:00Z", o: 736.6, h: 737.5, l: 736.6, c: 737.07, v: 14508, vw: 737.18, n: 92 },
  ],
  next_page_token: null,
  symbol: "SPY",
};

const CRYPTO_BARS = {
  bars: { "BTC/USD": [{ t: "2026-12-26T00:00:00Z", o: 49869.5, h: 49889.6, l: 49848.3, c: 49875.4, v: 0.0032, n: 3, vw: 49875.3 }] },
  next_page_token: null,
};

describe("AlpacaProvider contract (recorded fixtures, no live calls)", () => {
  test("entitlement labels Alpaca Basic as Real-time · IEX only (never consolidated), SIP override relabels", () => {
    const p = new AlpacaProvider({ apiKey: "k", apiSecret: "s" });
    expect(p.entitlement.providerId).toBe("alpaca");
    expect(p.entitlement.feedLabel).toBe("Real-time · IEX only");
    expect(p.entitlement.realtime).toBe(true);
    expect(p.entitlement.consolidated).toBe(false);
    expect(p.entitlement.exchanges).toContain("IEX");
    expect(p.entitlement.maxWsSymbols).toBe(30);
    expect(p.entitlement.limitations.join(" ")).toContain("IEX-only");
    const sip = new AlpacaProvider({ apiKey: "k", apiSecret: "s", feed: "sip" });
    expect(sip.entitlement.feedLabel).toBe("Real-time · SIP (all US exchanges)");
    expect(sip.entitlement.consolidated).toBe(true);
    expect(sip.entitlement.maxWsSymbols).toBeNull();
  });

  test("assets/search mapping keeps valid equities + crypto catalog; auth headers are server-only", async () => {
    const { fetchImpl, calls } = makeFetch([{ match: (u) => u.includes("/assets"), body: ASSETS }]);
    const p = new AlpacaProvider({ apiKey: "test-key", apiSecret: "test-secret", fetchImpl });
    const eq = await p.searchInstruments("sp", "us_equity");
    expect(eq.map((i) => i.id)).toEqual(["us_equity:SPY"]);
    expect(eq[0]).toMatchObject({ symbol: "SPY", assetClass: "us_equity", timezone: "America/New_York", tickSize: 0.01 });
    const crypto = await p.searchInstruments("btc-usd", "crypto_spot");
    expect(crypto[0]).toMatchObject({ id: "crypto_spot:BTC-USD", symbol: "BTC-USD", assetClass: "crypto_spot", timezone: "UTC" });
    const all = await p.listInstruments();
    expect(all.some((i) => i.symbol === "BAD.X")).toBe(false); // dotted symbols filtered
    expect(all.some((i) => i.id === "crypto_spot:BTC-USD")).toBe(true);
    // Auth headers present on server fetch; error text would redact if echoed
    expect(calls[0]!.headers["APCA-API-KEY-ID"]).toBe("test-key");
    expect(calls[0]!.headers["APCA-API-SECRET-KEY"]).toBe("test-secret");
    const unknown = await p.getInstrument("not-an-id");
    expect(unknown).toBeNull();
  });

  test("stock bars use feed=iex + timeframe mapping and map into Bar contract; crypto bars use v1beta3 endpoint", async () => {
    const { fetchImpl, calls } = makeFetch([
      { match: (u) => u.includes("/assets"), body: ASSETS },
      { match: (u) => u.includes("/v2/stocks/SPY/bars"), body: STOCK_BARS },
      { match: (u) => u.includes("/v1beta3/crypto/us/bars"), body: CRYPTO_BARS },
    ]);
    const p = new AlpacaProvider({ apiKey: "k", apiSecret: "s", fetchImpl });
    const bars = await p.getBars({ instrumentId: "us_equity:SPY", interval: "1m", from: Date.UTC(2026, 11, 24, 14, 30), to: Date.UTC(2026, 11, 24, 14, 35), limit: 10 });
    expect(bars.length).toBe(2);
    expect(bars[0]).toMatchObject({ instrumentId: "us_equity:SPY", interval: "1m", t: Date.parse("2026-12-24T14:30:00Z"), o: 736.6, h: 736.71, l: 736.31, c: 736.6, v: 8422, session: "regular", isClosed: true });
    const stockCall = calls.find((c) => c.url.includes("/v2/stocks/SPY/bars"))!;
    expect(stockCall.url).toContain("feed=iex");
    expect(stockCall.url).toContain("timeframe=1Min");
    expect(stockCall.url).toContain("adjustment=raw");
    const bars5 = await p.getBars({ instrumentId: "us_equity:SPY", interval: "5m", limit: 10 });
    expect(bars5.length).toBe(2);
    const call5 = calls.filter((c) => c.url.includes("/v2/stocks/SPY/bars")).pop()!;
    expect(call5.url).toContain("timeframe=5Min");
    const bars15 = await p.getBars({ instrumentId: "us_equity:SPY", interval: "15m", limit: 10 });
    expect(calls.filter((c) => c.url.includes("/v2/stocks/SPY/bars")).pop()!.url).toContain("timeframe=15Min");
    expect(bars15.length).toBe(2);
    const bars1h = await p.getBars({ instrumentId: "us_equity:SPY", interval: "1h", limit: 10 });
    expect(calls.filter((c) => c.url.includes("/v2/stocks/SPY/bars")).pop()!.url).toContain("timeframe=1Hour");
    expect(bars1h.length).toBe(2);
    const daily = await p.getBars({ instrumentId: "us_equity:SPY", interval: "1d", limit: 10 });
    const dailyCall = calls.filter((c) => c.url.includes("/v2/stocks/SPY/bars")).pop()!;
    expect(dailyCall.url).toContain("timeframe=1Day");
    expect(dailyCall.url).toContain("adjustment=split");
    expect(daily.length).toBe(2);

    const cbars = await p.getBars({ instrumentId: "crypto_spot:BTC-USD", interval: "1m", limit: 10 });
    expect(cbars.length).toBe(1);
    expect(cbars[0]).toMatchObject({ instrumentId: "crypto_spot:BTC-USD", interval: "1m", t: Date.parse("2026-12-26T00:00:00Z"), c: 49875.4, v: 0.0032, session: "all", isClosed: true });
    const cryptoCall = calls.find((c) => c.url.includes("/v1beta3/crypto/us/bars"))!;
    expect(cryptoCall.url).toContain("symbols=BTC%2FUSD");
    expect(cryptoCall.url).toContain("timeframe=1Min");
  });

  test("snapshot mapping for stock (IEX feed) and crypto", async () => {
    const { fetchImpl, calls } = makeFetch([
      { match: (u) => u.includes("/assets"), body: ASSETS },
      {
        match: (u) => u.includes("/v2/stocks/SPY/snapshot"),
        body: {
          symbol: "SPY",
          latestTrade: { t: "2026-12-24T17:59:59Z", p: 740.08, s: 40 },
          latestQuote: { t: "2026-12-24T18:00:00Z", bp: 739.9, bs: 10, ap: 740.2, as: 12 },
          minuteBar: { t: "2026-12-24T17:59:00Z", o: 739.46, h: 740.22, l: 739.35, c: 740.08, v: 32289 },
          dailyBar: { t: "2026-12-24T14:30:00Z", o: 736, h: 741, l: 735, c: 740.08, v: 1155911 },
          prevDailyBar: { t: "2026-12-23T14:30:00Z", o: 735, h: 741, l: 734, c: 740.23, v: 1000000 },
        },
      },
      {
        match: (u) => u.includes("/v1beta3/crypto/us/snapshots"),
        body: {
          snapshots: {
            "BTC/USD": {
              dailyBar: { t: "2026-12-26T00:00:00Z", o: 49869, h: 50094, l: 48635, c: 49274, v: 0.386 },
              prevDailyBar: { t: "2026-12-25T00:00:00Z", o: 49000, h: 49500, l: 48800, c: 49000, v: 1.2 },
              latestTrade: { t: "2026-12-26T13:43:18Z", p: 49285.75, s: 0.0003 },
              latestQuote: { t: "2026-12-26T13:45:22Z", bp: 49279.4, bs: 0.001, ap: 49294.6, as: 0.001 },
              minuteBar: { t: "2026-12-26T13:45:00Z", o: 49260, h: 49290, l: 49250, c: 49285, v: 0.01 },
            },
          },
        },
      },
    ]);
    const p = new AlpacaProvider({ apiKey: "k", apiSecret: "s", fetchImpl });
    const snap = await p.getSnapshot("us_equity:SPY");
    expect(snap).not.toBeNull();
    expect(snap!.last).toBe(740.08);
    expect(snap!.prevClose).toBe(740.23);
    expect(snap!.volume).toBe(1155911);
    expect(snap!.freshness).toBe("live");
    expect(snap!.bid).toBe(739.9);
    expect(snap!.ask).toBe(740.2);
    expect(calls.find((c) => c.url.includes("/v2/stocks/SPY/snapshot"))!.url).toContain("feed=iex");
    const csnap = await p.getSnapshot("crypto_spot:BTC-USD");
    expect(csnap!.last).toBe(49285.75);
    expect(csnap!.prevClose).toBe(49000);
    expect(csnap!.marketStatus).toBe("open");
  });

  test("websocket auth/subscribe/resubscribe/cleanup and event normalization (stocks IEX + crypto)", async () => {
    FakeSocket.instances = [];
    const { fetchImpl } = makeFetch([{ match: (u) => u.includes("/assets"), body: ASSETS }]);
    const p = new AlpacaProvider({ apiKey: "k", apiSecret: "s", fetchImpl, WebSocketImpl: FakeSocket as unknown as typeof WebSocket });
    const events: MarketEvent[] = [];
    const off = p.onEvent((e) => events.push(e));
    await p.setSubscriptions(["us_equity:SPY", "crypto_spot:BTC-USD"]);
    expect(FakeSocket.instances.length).toBe(2);
    const stockWs = FakeSocket.instances.find((w) => w.url.includes("/v2/iex"))!;
    const cryptoWs = FakeSocket.instances.find((w) => w.url.includes("/v1beta3/crypto/us"))!;
    expect(stockWs).toBeDefined();
    expect(cryptoWs).toBeDefined();
    stockWs.simulateOpen();
    expect(stockWs.sent[0]).toEqual({ action: "auth", key: "k", secret: "s" });
    stockWs.simulateMessage([{ T: "success", msg: "connected" }, { T: "success", msg: "authenticated" }]);
    expect(stockWs.sent[1]).toEqual({ action: "subscribe", trades: ["SPY"], quotes: ["SPY"] });
    stockWs.simulateMessage([
      { T: "t", S: "SPY", i: 12345, x: "V", p: 740.08, s: 40, t: "2026-12-24T17:59:59.549879655Z" },
      { T: "q", S: "SPY", bx: "V", bp: 740.0, bs: 5, ax: "V", ap: 740.1, as: 7, t: "2026-12-24T17:59:59.700Z" },
      { T: "t", S: "QQQ", i: 999, p: 600, s: 1, t: "2026-12-24T17:59:59.900Z" },
    ]);
    const trade = events.find((e) => e.type === "trade");
    expect(trade && trade.type === "trade" && trade.tick).toMatchObject({ instrumentId: "us_equity:SPY", price: 740.08, size: 40, id: "12345", ts: Date.parse("2026-12-24T17:59:59.549879655Z") });
    const quote = events.find((e) => e.type === "quote");
    expect(quote && quote.type === "quote" && quote.tick).toMatchObject({ instrumentId: "us_equity:SPY", bid: 740, ask: 740.1, bidSize: 5, askSize: 7 });
    // Unsubscribed symbol ignored
    expect(events.some((e) => (e.type === "trade" && e.tick.instrumentId === "us_equity:QQQ"))).toBe(false);

    cryptoWs.simulateOpen();
    cryptoWs.simulateMessage([{ T: "success", msg: "authenticated" }]);
    expect(cryptoWs.sent[1]).toEqual({ action: "subscribe", trades: ["BTC/USD"], quotes: ["BTC/USD"] });
    cryptoWs.simulateMessage([{ T: "t", S: "BTC/USD", i: 77, p: 49250.5, s: 0.01, t: "2026-12-26T13:45:00.000Z" }]);
    const ctrade = events.filter((e) => e.type === "trade").pop();
    expect(ctrade && ctrade.type === "trade" && ctrade.tick).toMatchObject({ instrumentId: "crypto_spot:BTC-USD", price: 49250.5, size: 0.01 });

    // Subscription delta sends unsubscribe/subscribe without reconnecting
    await p.setSubscriptions(["us_equity:QQQ", "crypto_spot:BTC-USD"]);
    expect(stockWs.sent.some((m) => m.action === "unsubscribe" && m.trades?.[0] === "SPY")).toBe(true);
    expect(stockWs.sent.some((m) => m.action === "subscribe" && m.trades?.[0] === "QQQ")).toBe(true);

    // Entitlement errors surface honestly
    stockWs.simulateMessage([{ T: "error", code: 409, msg: "insufficient subscription" }]);
    await new Promise((r) => setTimeout(r, 20));
    const status = p.getStatus();
    expect(status.lastError).toContain("insufficient subscription");

    // Closing stops handlers and reconnect timers
    off();
    await p.close();
    expect(stockWs.closed).toBe(true);
    expect(cryptoWs.closed).toBe(true);
  });
});
