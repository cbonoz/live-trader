import { describe, expect, test } from "bun:test";
import {
  BarSchema,
  ForecastSchema,
  InstrumentSchema,
  WS_CHANNELS,
  WsClientMessageSchema,
  WsServerMessageSchema,
  ok,
} from "./index";

const instrument = {
  id: "us_equity:SPY",
  symbol: "SPY",
  name: "SPDR S&P 500 ETF Trust",
  assetClass: "us_equity",
  exchange: "NYSE Arca",
  currency: "USD",
  timezone: "America/New_York",
  tickSize: 0.01,
  tradable: true,
} as const;

describe("contracts", () => {
  test("instrument round-trip and invalid id rejection", () => {
    expect(InstrumentSchema.parse(instrument)).toEqual(instrument);
    expect(InstrumentSchema.safeParse({ ...instrument, id: "SPY" }).success).toBe(false);
  });

  test("bar rejects OHLC invariant violations and negative volume", () => {
    const bar = { instrumentId: "us_equity:SPY", interval: "1m", t: 1_700_000_000_000, o: 100, h: 101, l: 99, c: 100.5, v: 10, session: "regular", isClosed: false };
    expect(BarSchema.parse(bar).c).toBe(100.5);
    expect(BarSchema.safeParse({ ...bar, h: 99.5 }).success).toBe(false);
    expect(BarSchema.safeParse({ ...bar, l: 101 }).success).toBe(false);
    expect(BarSchema.safeParse({ ...bar, v: -1 }).success).toBe(false);
  });

  test("forecast requires bounded probability and valid horizon", () => {
    const f = {
      id: "f1",
      instrumentId: "us_equity:SPY",
      interval: "1m",
      asOf: 1_700_000_060_000,
      horizonMinutes: 5,
      modelKey: "baseline_drift_vol",
      modelVersion: "baseline_drift_vol.v1",
      status: "ok",
      anchorPrice: 100,
      directionProbUp: 0.56,
      expectedReturnBps: 1,
      quantiles: { p10: -0.002, p50: 0.0008, p90: 0.003 },
      isIntrabar: false,
      trainingCutoff: 1_700_000_060_000,
      sampleSize: 100,
    };
    expect(ForecastSchema.parse(f).horizonMinutes).toBe(5);
    expect(ForecastSchema.safeParse({ ...f, directionProbUp: 1.2 }).success).toBe(false);
    expect(ForecastSchema.safeParse({ ...f, horizonMinutes: 7 }).success).toBe(false);
  });

  test("WS client subscribe accepts known channels and rejects malformed/unknown", () => {
    const valid = { v: 1, type: "subscribe", id: "req-1", instrumentId: "us_equity:SPY", interval: "1m", channels: [...WS_CHANNELS] };
    expect(WsClientMessageSchema.parse(valid)).toMatchObject({ type: "subscribe", instrumentId: "us_equity:SPY" });
    expect(WsClientMessageSchema.safeParse({ ...valid, channels: ["evil"] }).success).toBe(false);
    expect(WsClientMessageSchema.safeParse({ ...valid, type: "orders" }).success).toBe(false);
    expect(WsClientMessageSchema.safeParse({ ...valid, v: 2 }).success).toBe(false);
    expect(WsClientMessageSchema.safeParse({ v: 1, type: "set_watchlist", instrumentIds: ["bad"] }).success).toBe(false);
  });

  test("WS server frames parse", () => {
    const hello = { v: 1, type: "hello", ts: 1, data: { connectionId: "c1", serverTime: 1, heartbeatMs: 10000, protocol: 1 } };
    expect(WsServerMessageSchema.parse(hello).type).toBe("hello");
    const hb = { v: 1, type: "heartbeat", ts: 1 };
    expect(WsServerMessageSchema.parse(hb).type).toBe("heartbeat");
    expect(WsServerMessageSchema.safeParse({ v: 1, type: "quote", ts: 1, seq: 1, data: {} }).success).toBe(false);
  });

  test("envelope helper", () => {
    expect(ok([1, 2])).toEqual({ data: [1, 2] });
    expect(ok([], { total: 0 })).toEqual({ data: [], meta: { total: 0 } });
  });
});
