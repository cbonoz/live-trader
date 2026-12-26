import { z } from "zod";

/* ------------------------------------------------------------------ */
/* Primitives & constants                                              */
/* ------------------------------------------------------------------ */

export const AssetClassSchema = z.enum(["us_equity", "crypto_spot"]);
export type AssetClass = z.infer<typeof AssetClassSchema>;

export const IntervalSchema = z.enum(["1m", "5m", "15m", "1h", "1d"]);
export type Interval = z.infer<typeof IntervalSchema>;

export const SessionSchema = z.enum(["regular", "extended", "all"]);
export type Session = z.infer<typeof SessionSchema>;

export const DataFreshnessSchema = z.enum(["live", "delayed", "eod", "demo"]);
export type DataFreshness = z.infer<typeof DataFreshnessSchema>;

export const MarketStatusSchema = z.enum(["pre", "open", "post", "closed", "unknown"]);
export type MarketStatus = z.infer<typeof MarketStatusSchema>;

export const MarketPhaseSchema = z.enum(["pre", "open", "post", "closed", "24/7"]);
export type MarketPhase = z.infer<typeof MarketPhaseSchema>;

export const SessionLabelSchema = z.enum(["PRE", "RTH", "AH", "CLOSED", "24/7"]);
export type SessionLabel = z.infer<typeof SessionLabelSchema>;

export type ForecastHorizon = 5 | 15 | 30 | 60;

export const INTERVAL_MS: Record<Interval, number> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "1d": 86_400_000,
};

export const FORECAST_HORIZONS: Record<"1m" | "5m", readonly ForecastHorizon[]> = {
  "1m": [5, 15, 30],
  "5m": [15, 30, 60],
};

export const DEFAULT_WATCHLIST = ["us_equity:SPY", "us_equity:QQQ", "crypto_spot:BTC-USD"];
export const DEFAULT_INSTRUMENT = "us_equity:SPY";

export const WS_CHANNELS = ["quote", "bars", "indicators", "forecast"] as const;
export const WsChannelSchema = z.enum(WS_CHANNELS);
export type WsChannel = z.infer<typeof WsChannelSchema>;

export const MAX_WATCHLIST = 50;
export const MAX_MULTI_CHART = 4;
export const PROTOCOL_VERSION = 1 as const;

/* ------------------------------------------------------------------ */
/* Domain: instrument / bars / quotes                                  */
/* ------------------------------------------------------------------ */

export const InstrumentIdSchema = z
  .string()
  .regex(/^(us_equity|crypto_spot):[A-Z0-9][A-Z0-9.\-]{0,15}$/, "Invalid instrument id");
export type InstrumentId = string;

export const InstrumentSchema = z.object({
  id: InstrumentIdSchema,
  symbol: z.string().min(1),
  name: z.string().min(1),
  assetClass: AssetClassSchema,
  exchange: z.string().min(1),
  currency: z.string().min(1),
  timezone: z.string().min(1),
  tickSize: z.number().positive(),
  tradable: z.boolean(),
});
export type Instrument = z.infer<typeof InstrumentSchema>;

export const BarSchema = z
  .object({
    instrumentId: InstrumentIdSchema,
    interval: IntervalSchema,
    t: z.number().int().nonnegative(),
    o: z.number().finite().positive(),
    h: z.number().finite().positive(),
    l: z.number().finite().positive(),
    c: z.number().finite().positive(),
    v: z.number().finite().nonnegative(),
    session: SessionSchema,
    isClosed: z.boolean(),
    seq: z.number().int().optional(),
  })
  .refine((b) => b.l <= Math.min(b.o, b.c) && b.h >= Math.max(b.o, b.c), {
    message: "OHLC invariant violated (requires low <= open/close <= high)",
  });
export type Bar = z.infer<typeof BarSchema>;

export const QuoteSchema = z.object({
  instrumentId: InstrumentIdSchema,
  ts: z.number().int().nonnegative(),
  receivedAt: z.number().int().nonnegative(),
  last: z.number().finite().positive(),
  bid: z.number().finite().positive().optional(),
  ask: z.number().finite().positive().optional(),
  bidSize: z.number().finite().nonnegative().optional(),
  askSize: z.number().finite().nonnegative().optional(),
  open: z.number().finite().positive(),
  high: z.number().finite().positive(),
  low: z.number().finite().positive(),
  prevClose: z.number().finite().positive(),
  volume: z.number().finite().nonnegative(),
  change: z.number().finite(),
  changePct: z.number().finite(),
  freshness: DataFreshnessSchema,
  marketStatus: MarketStatusSchema,
});
export type Quote = z.infer<typeof QuoteSchema>;

export const SessionInfoSchema = z.object({
  instrumentId: InstrumentIdSchema,
  phase: MarketPhaseSchema,
  marketStatus: MarketStatusSchema,
  sessionLabel: SessionLabelSchema,
  isOpen: z.boolean(),
  isRegularOpen: z.boolean(),
  nextOpen: z.number().int().nullable(),
  nextClose: z.number().int().nullable(),
  lastUpdate: z.number().int().nullable(),
  timezone: z.string(),
  extendedEntitled: z.boolean(),
  stale: z.boolean().optional(),
  staleSince: z.number().int().nullable().optional(),
  note: z.string().optional(),
});
export type SessionInfo = z.infer<typeof SessionInfoSchema>;

export const TradingDaySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  open: z.string().regex(/^\d{2}:\d{2}$/),
  close: z.string().regex(/^\d{2}:\d{2}$/),
  sessionOpen: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  sessionClose: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  earlyClose: z.boolean().optional(),
});
export type TradingDay = z.infer<typeof TradingDaySchema>;

/* ------------------------------------------------------------------ */
/* Indicators                                                          */
/* ------------------------------------------------------------------ */

export const IndicatorLatestSchema = z.object({
  key: z.string(),
  indicatorId: z.string(),
  name: z.string(),
  pane: z.enum(["overlay", "oscillator"]),
  params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])),
  values: z.record(z.string(), z.number().nullable()),
  state: z.enum(["bullish", "bearish", "neutral", "overbought", "oversold", "warming_up"]),
  warmupRemaining: z.number().int().nonnegative(),
  asOf: z.number().int().nullable(),
  includesFormingBar: z.boolean(),
});
export type IndicatorLatest = z.infer<typeof IndicatorLatestSchema>;

export const IndicatorSnapshotMessageSchema = z.object({
  instrumentId: InstrumentIdSchema,
  interval: IntervalSchema,
  asOf: z.number().int().nullable(),
  includesFormingBar: z.boolean(),
  finalized: z.boolean(),
  values: z.record(z.string(), z.record(z.string(), z.number().nullable())),
  latest: z.array(IndicatorLatestSchema).optional(),
});
export type IndicatorSnapshotMessage = z.infer<typeof IndicatorSnapshotMessageSchema>;

export const IndicatorSeriesSchema = z.object({
  key: z.string(),
  indicatorId: z.string(),
  name: z.string(),
  pane: z.enum(["overlay", "oscillator"]),
  params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])),
  values: z.record(z.string(), z.array(z.number().nullable())),
  meta: z.record(z.string(), z.unknown()).optional(),
});
export type IndicatorSeries = z.infer<typeof IndicatorSeriesSchema>;

export type IndicatorParams = Record<string, number | string | boolean>;

export const IndicatorConfigSchema = z.object({
  key: z.string().min(1),
  indicatorId: z.string().min(1),
  params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])),
  pane: z.enum(["overlay", "oscillator"]),
  color: z.string().optional(),
  visible: z.boolean().default(true),
  paneIndex: z.number().int().positive().optional(),
});
export type IndicatorConfig = z.infer<typeof IndicatorConfigSchema>;

export const TechnicalsSummarySchema = z.object({
  instrumentId: InstrumentIdSchema,
  interval: IntervalSchema,
  asOf: z.number().int().nullable(),
  includesFormingBar: z.boolean(),
  finalized: z.boolean(),
  lines: z.array(z.object({ label: z.string(), text: z.string(), ruleId: z.string() })),
  conditions: z.array(z.object({ ruleId: z.string(), text: z.string(), met: z.boolean() })),
});
export type TechnicalsSummary = z.infer<typeof TechnicalsSummarySchema>;

/* ------------------------------------------------------------------ */
/* Forecasts                                                           */
/* ------------------------------------------------------------------ */

export const ForecastIntervalSchema = z.enum(["1m", "5m"]);
export const ForecastStatusSchema = z.enum(["ok", "abstain", "insufficient_data"]);
export type ForecastStatus = z.infer<typeof ForecastStatusSchema>;

export const QuantilesSchema = z.object({
  p10: z.number().finite(),
  p50: z.number().finite(),
  p90: z.number().finite(),
});
export type Quantiles = z.infer<typeof QuantilesSchema>;

export const ForecastSchema = z.object({
  id: z.string(),
  instrumentId: InstrumentIdSchema,
  interval: ForecastIntervalSchema,
  asOf: z.number().int().nonnegative(),
  horizonMinutes: z.union([z.literal(5), z.literal(15), z.literal(30), z.literal(60)]),
  modelKey: z.string(),
  modelVersion: z.string(),
  status: ForecastStatusSchema,
  reason: z.string().optional(),
  anchorPrice: z.number().finite().positive().nullable(),
  directionProbUp: z.number().min(0).max(1).nullable(),
  expectedReturnBps: z.number().finite().nullable(),
  quantiles: QuantilesSchema.nullable(),
  isIntrabar: z.boolean(),
  trainingCutoff: z.number().int().nullable(),
  sampleSize: z.number().int().nonnegative().nullable(),
  fallback: z.boolean().optional(),
  createdAt: z.number().int().nonnegative().optional(),
});
export type Forecast = z.infer<typeof ForecastSchema>;

export const ForecastBundleSchema = z.object({
  instrumentId: InstrumentIdSchema,
  interval: ForecastIntervalSchema,
  anchorAsOf: z.number().int().nullable(),
  generatedAt: z.number().int(),
  horizonSet: z.array(z.union([z.literal(5), z.literal(15), z.literal(30), z.literal(60)])),
  forecasts: z.array(ForecastSchema),
  lastValid: z.array(ForecastSchema).default([]),
  nextUpdateAt: z.number().int().nullable(),
  read: z.string(),
  session: SessionInfoSchema,
  stale: z.boolean().optional(),
});
export type ForecastBundle = z.infer<typeof ForecastBundleSchema>;

export const ForecastOutcomeSchema = z.object({
  forecastId: z.string(),
  realizedReturn: z.number().finite(),
  directionCorrect: z.boolean(),
  insideP10P90: z.boolean(),
  scoredAt: z.number().int().nonnegative(),
});
export type ForecastOutcome = z.infer<typeof ForecastOutcomeSchema>;

export const ModelCardSchema = z.object({
  modelVersion: z.string(),
  modelKey: z.string(),
  assetClass: AssetClassSchema,
  interval: ForecastIntervalSchema,
  status: z.enum(["baseline", "champion", "candidate", "retired"]),
  description: z.string(),
  featureSchemaVersion: z.string(),
  trainingCutoff: z.number().int().nullable(),
  createdAt: z.number().int(),
  promotedAt: z.number().int().nullable(),
  metrics: z.record(z.string(), z.unknown()),
  limitations: z.array(z.string()),
  evaluationWindow: z
    .object({ from: z.number().int().nullable(), to: z.number().int().nullable(), sampleSize: z.number().int().nonnegative() })
    .optional(),
});
export type ModelCard = z.infer<typeof ModelCardSchema>;

export const ScorecardSchema = z.object({
  modelVersion: z.string(),
  sampleSize: z.number().int().nonnegative(),
  windowSessions: z.number().int().nonnegative(),
  brierScore: z.number().finite().nullable(),
  baselineBrierScore: z.number().finite().nullable(),
  directionAccuracy: z.number().finite().nullable(),
  pinballLoss: z.number().finite().nullable(),
  baselinePinballLoss: z.number().finite().nullable(),
  intervalCoverage: z.number().finite().nullable(),
  calibration: z.array(z.object({ bucket: z.string(), predicted: z.number(), observed: z.number(), count: z.number() })),
  lastUpdate: z.number().int().nullable(),
  degraded: z.boolean().optional(),
});
export type Scorecard = z.infer<typeof ScorecardSchema>;

/* ------------------------------------------------------------------ */
/* Recap / replay / what-if                                            */
/* ------------------------------------------------------------------ */

export const RecapEventKindSchema = z.enum(["momentum", "trend", "volatility", "forecast", "session"]);
export type RecapEventKind = z.infer<typeof RecapEventKindSchema>;

export const RecapEventSchema = z.object({
  id: z.string(),
  instrumentId: InstrumentIdSchema,
  sessionDate: z.string(),
  ts: z.number().int().nonnegative(),
  kind: RecapEventKindSchema,
  ruleId: z.string(),
  ruleText: z.string(),
  directionHint: z.enum(["up", "down", "long", "short"]).optional(),
  relatedForecastId: z.string().optional(),
  price: z.number().finite().positive(),
  interval: IntervalSchema.optional(),
});
export type RecapEvent = z.infer<typeof RecapEventSchema>;

export const WhatIfExitRuleSchema = z.union([
  z.object({ type: z.literal("bars"), bars: z.number().int().min(1).max(240) }),
  z.object({ type: z.literal("target_stop"), targetAtr: z.number().positive().max(10).optional(), stopAtr: z.number().positive().max(10).optional(), maxBars: z.number().int().min(1).max(240).default(60) }),
  z.object({ type: z.literal("manual"), exitTs: z.number().int().nonnegative() }),
]);
export type WhatIfExitRule = z.infer<typeof WhatIfExitRuleSchema>;

export const WhatIfRequestSchema = z.object({
  instrumentId: InstrumentIdSchema,
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  interval: z.enum(["1m", "5m"]),
  ruleId: z.string(),
  eventTs: z.number().int().nonnegative(),
  direction: z.enum(["long", "short"]),
  sizeType: z.enum(["shares", "dollars"]),
  size: z.number().positive(),
  exitRule: WhatIfExitRuleSchema,
  slippageBps: z.number().nonnegative().max(200).optional(),
  feeBps: z.number().nonnegative().max(200).optional(),
  commissionPerTrade: z.number().nonnegative().max(100).optional(),
});
export type WhatIfRequest = z.infer<typeof WhatIfRequestSchema>;

export const WhatIfResultSchema = z.object({
  instrumentId: InstrumentIdSchema,
  date: z.string(),
  interval: IntervalSchema,
  ruleId: z.string(),
  eventTs: z.number().int(),
  direction: z.enum(["long", "short"]),
  entryTs: z.number().int(),
  entryPrice: z.number(),
  exitTs: z.number().int(),
  exitPrice: z.number(),
  qty: z.number(),
  entryNotional: z.number(),
  exitNotional: z.number(),
  fees: z.number(),
  grossPnl: z.number(),
  netPnl: z.number(),
  returnPct: z.number(),
  mfePct: z.number(),
  maePct: z.number(),
  barsHeld: z.number().int(),
  exitReason: z.string(),
  slippageBps: z.number(),
  feeBps: z.number(),
  notes: z.array(z.string()),
  hypothetical: z.literal(true),
  optionsAvailable: z.literal(false),
  optionsNote: z.string(),
});
export type WhatIfResult = z.infer<typeof WhatIfResultSchema>;

export const RecapResponseSchema = z.object({
  instrumentId: InstrumentIdSchema,
  sessionDate: z.string(),
  interval: z.enum(["1m", "5m"]),
  session: SessionSchema,
  timezone: z.string(),
  available: z.boolean(),
  reason: z.string().optional(),
  suggestedDate: z.string().optional(),
  bars: z.array(BarSchema),
  warmupBars: z.array(BarSchema),
  forecasts: z.array(ForecastSchema),
  events: z.array(RecapEventSchema),
  optionChainAvailable: z.literal(false),
  pointInTimeNote: z.string(),
  dataSource: DataFreshnessSchema,
});
export type RecapResponse = z.infer<typeof RecapResponseSchema>;

export const RecapAvailabilitySchema = z.object({
  instrumentId: InstrumentIdSchema,
  dates: z.array(z.object({ date: z.string(), available: z.boolean(), bars: z.number().int().nonnegative(), reason: z.string().optional() })),
  defaultDate: z.string().nullable(),
  lastSessionDate: z.string().nullable(),
});
export type RecapAvailability = z.infer<typeof RecapAvailabilitySchema>;

/* ------------------------------------------------------------------ */
/* Drawings / layouts / watchlists                                     */
/* ------------------------------------------------------------------ */

export const DrawingKindSchema = z.enum(["trendline", "horizontal", "ray", "rectangle", "channel", "fib", "text", "measure"]);
export type DrawingKind = z.infer<typeof DrawingKindSchema>;

export const DrawingPointSchema = z.object({ time: z.number().int(), price: z.number().finite() });
export type DrawingPoint = z.infer<typeof DrawingPointSchema>;

export const DrawingStyleSchema = z.object({
  color: z.string().optional(),
  width: z.number().min(0.5).max(6).optional(),
  dash: z.enum(["solid", "dashed", "dotted"]).optional(),
  fillOpacity: z.number().min(0).max(1).optional(),
  text: z.string().max(240).optional(),
  fontSize: z.number().min(8).max(32).optional(),
  extendLeft: z.boolean().optional(),
  extendRight: z.boolean().optional(),
  reversed: z.boolean().optional(),
});

export type DrawingStyle = z.infer<typeof DrawingStyleSchema>;

export const DrawingSchema = z.object({
  id: z.string(),
  instrumentId: InstrumentIdSchema,
  kind: DrawingKindSchema,
  points: z.array(DrawingPointSchema).min(1).max(4),
  style: DrawingStyleSchema,
  locked: z.boolean(),
  visible: z.boolean(),
  zIndex: z.number().int(),
  version: z.number().int(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type Drawing = z.infer<typeof DrawingSchema>;

export const DrawingCreateSchema = z.object({
  instrumentId: InstrumentIdSchema,
  kind: DrawingKindSchema,
  points: z.array(DrawingPointSchema).min(1).max(4),
  style: DrawingStyleSchema.default({}),
  locked: z.boolean().default(false),
  visible: z.boolean().default(true),
  zIndex: z.number().int().default(1),
});
export type DrawingCreate = z.infer<typeof DrawingCreateSchema>;

export const DrawingUpdateSchema = z.object({
  points: z.array(DrawingPointSchema).min(1).max(4).optional(),
  style: DrawingStyleSchema.optional(),
  locked: z.boolean().optional(),
  visible: z.boolean().optional(),
  zIndex: z.number().int().optional(),
  version: z.number().int().optional(),
});
export type DrawingUpdate = z.infer<typeof DrawingUpdateSchema>;

export const LayoutSchema = z.object({
  id: z.string(),
  name: z.string(),
  indicators: z.array(IndicatorConfigSchema),
  chartType: z.enum(["candles", "line"]).default("candles"),
  showVolume: z.boolean().default(true),
  showForecastCone: z.boolean().default(true),
  logScale: z.boolean().default(false),
  updatedAt: z.number().int(),
});
export type Layout = z.infer<typeof LayoutSchema>;

export const LayoutPutSchema = LayoutSchema.omit({ updatedAt: true }).partial().extend({
  name: z.string().optional(),
  indicators: z.array(IndicatorConfigSchema).optional(),
});
export type LayoutPut = z.infer<typeof LayoutPutSchema>;

export const WatchlistSchema = z.object({
  id: z.string(),
  name: z.string(),
  items: z.array(InstrumentIdSchema),
  sort: z.enum(["manual", "changePct", "relativeVolume"]).default("manual"),
  updatedAt: z.number().int(),
});
export type Watchlist = z.infer<typeof WatchlistSchema>;

export const WatchlistPutSchema = z.object({
  items: z.array(InstrumentIdSchema).max(MAX_WATCHLIST).optional(),
  sort: z.enum(["manual", "changePct", "relativeVolume"]).optional(),
});
export type WatchlistPut = z.infer<typeof WatchlistPutSchema>;

/* ------------------------------------------------------------------ */
/* Alerts                                                              */
/* ------------------------------------------------------------------ */

export const AlertKindSchema = z.enum(["price_cross", "pct_move", "vwap_cross", "rsi", "macd_cross", "volume_spike", "forecast_prob"]);
export type AlertKind = z.infer<typeof AlertKindSchema>;

export const AlertParamsSchema = z.record(z.string(), z.union([z.number(), z.string(), z.boolean()]));
export type AlertParams = z.infer<typeof AlertParamsSchema>;

export const AlertStatusSchema = z.enum(["active", "paused", "triggered", "expired"]);

export const AlertSchema = z.object({
  id: z.string(),
  instrumentId: InstrumentIdSchema,
  kind: AlertKindSchema,
  params: AlertParamsSchema,
  oneShot: z.boolean(),
  cooldownSec: z.number().int().nonnegative(),
  status: AlertStatusSchema,
  ruleText: z.string(),
  createdAt: z.number().int(),
  triggeredAt: z.number().int().nullable(),
  expiresAt: z.number().int().nullable(),
});
export type Alert = z.infer<typeof AlertSchema>;

export const AlertCreateSchema = z.object({
  instrumentId: InstrumentIdSchema,
  kind: AlertKindSchema,
  params: AlertParamsSchema,
  oneShot: z.boolean().default(true),
  cooldownSec: z.number().int().min(0).max(86400).default(60),
  expiresAt: z.number().int().nullable().optional(),
});
export type AlertCreate = z.infer<typeof AlertCreateSchema>;

export const AlertUpdateSchema = z.object({
  status: z.enum(["active", "paused"]).optional(),
  params: AlertParamsSchema.optional(),
  cooldownSec: z.number().int().min(0).max(86400).optional(),
});
export type AlertUpdate = z.infer<typeof AlertUpdateSchema>;

export const AlertEventSchema = z.object({
  id: z.string(),
  alertId: z.string(),
  instrumentId: InstrumentIdSchema,
  kind: AlertKindSchema,
  triggeredAt: z.number().int(),
  triggerTs: z.number().int(),
  triggerPrice: z.number().finite(),
  context: z.record(z.string(), z.unknown()),
  dedupeKey: z.string(),
  message: z.string(),
  deliveredAt: z.number().int().nullable(),
});
export type AlertEvent = z.infer<typeof AlertEventSchema>;

/* ------------------------------------------------------------------ */
/* Providers                                                           */
/* ------------------------------------------------------------------ */

export const ProviderEntitlementSchema = z.object({
  providerId: z.string(),
  name: z.string(),
  feedLabel: z.string(),
  realtime: z.boolean(),
  consolidated: z.boolean(),
  delayMinutes: z.number().nonnegative(),
  exchanges: z.string(),
  extendedHours: z.boolean(),
  crypto: z.boolean(),
  maxWsSymbols: z.number().int().positive().nullable(),
  freshness: DataFreshnessSchema,
  attribution: z.string(),
  limitations: z.array(z.string()),
});
export type ProviderEntitlement = z.infer<typeof ProviderEntitlementSchema>;

export const ProviderStatusSchema = z.object({
  providerId: z.string(),
  connected: z.boolean(),
  feedLabel: z.string(),
  freshness: DataFreshnessSchema,
  lastMessageAt: z.number().int().nullable(),
  lastError: z.string().nullable(),
  reconnects: z.number().int().nonnegative(),
  subscribedSymbols: z.array(z.string()),
  entitlement: ProviderEntitlementSchema,
});
export type ProviderStatus = z.infer<typeof ProviderStatusSchema>;

/* ------------------------------------------------------------------ */
/* Workspace status                                                    */
/* ------------------------------------------------------------------ */

export const AppModeSchema = z.enum(["live", "demo", "replay"]);
export type AppMode = z.infer<typeof AppModeSchema>;

export const AppStatusSchema = z.object({
  mode: AppModeSchema,
  provider: ProviderStatusSchema,
  serverTime: z.number().int(),
  forecastEnabled: z.boolean(),
  forecastIntrabarEnabled: z.boolean(),
  defaultInstrument: InstrumentIdSchema,
  defaultWatchlist: z.array(InstrumentIdSchema),
  appTimezone: z.string(),
  mlService: z.object({ configured: z.boolean(), reachable: z.boolean().nullable(), mode: z.string() }),
  version: z.string(),
});
export type AppStatus = z.infer<typeof AppStatusSchema>;

/* ------------------------------------------------------------------ */
/* WebSocket protocol v1                                               */
/* ------------------------------------------------------------------ */

export const WsSubscribeSchema = z.object({
  v: z.literal(1),
  type: z.literal("subscribe"),
  id: z.string().max(80).optional(),
  instrumentId: InstrumentIdSchema,
  interval: IntervalSchema,
  channels: z.array(WsChannelSchema).min(1).max(4),
});
export const WsUnsubscribeSchema = z.object({
  v: z.literal(1),
  type: z.literal("unsubscribe"),
  id: z.string().max(80).optional(),
  instrumentId: InstrumentIdSchema,
});
export const WsSetIntervalSchema = z.object({
  v: z.literal(1),
  type: z.literal("set_interval"),
  id: z.string().max(80).optional(),
  interval: IntervalSchema,
});
export const WsSetWatchlistSchema = z.object({
  v: z.literal(1),
  type: z.literal("set_watchlist"),
  id: z.string().max(80).optional(),
  instrumentIds: z.array(InstrumentIdSchema).max(MAX_WATCHLIST),
});
export const WsPingSchema = z.object({
  v: z.literal(1),
  type: z.literal("ping"),
  id: z.string().max(80).optional(),
});
export const WsClientMessageSchema = z.discriminatedUnion("type", [
  WsSubscribeSchema,
  WsUnsubscribeSchema,
  WsSetIntervalSchema,
  WsSetWatchlistSchema,
  WsPingSchema,
]);
export type WsClientMessage = z.infer<typeof WsClientMessageSchema>;

export const WatchlistQuoteSchema = z.object({
  instrumentId: InstrumentIdSchema,
  ts: z.number().int(),
  last: z.number().finite(),
  change: z.number().finite(),
  changePct: z.number().finite(),
  prevClose: z.number().finite(),
  open: z.number().finite(),
  gapPct: z.number().finite().nullable(),
  relativeVolume: z.number().finite().nullable(),
  sessionLabel: SessionLabelSchema,
  marketStatus: MarketStatusSchema,
  freshness: DataFreshnessSchema,
  direction: z.enum(["up", "down", "flat"]),
});
export type WatchlistQuote = z.infer<typeof WatchlistQuoteSchema>;

type FrameBase = { v: 1; ts: number; seq?: number; id?: string };

export const WsHelloSchema = z.object({
  v: z.literal(1),
  type: z.literal("hello"),
  ts: z.number().int(),
  data: z.object({
    connectionId: z.string(),
    serverTime: z.number().int(),
    heartbeatMs: z.number().int(),
    protocol: z.literal(1),
  }),
});
export const WsSubscribedSchema = z.object({
  v: z.literal(1),
  type: z.literal("subscribed"),
  ts: z.number().int(),
  id: z.string().optional(),
  data: z.object({
    instrumentId: InstrumentIdSchema,
    interval: IntervalSchema,
    channels: z.array(WsChannelSchema),
    lastSeq: z.number().int().nonnegative(),
  }),
});
export const WsQuoteSchema = z.object({
  v: z.literal(1),
  type: z.literal("quote"),
  ts: z.number().int(),
  seq: z.number().int(),
  data: QuoteSchema,
});
export const WsBarUpdateSchema = z.object({
  v: z.literal(1),
  type: z.literal("bar_update"),
  ts: z.number().int(),
  seq: z.number().int(),
  data: z.object({ instrumentId: InstrumentIdSchema, interval: IntervalSchema, bar: BarSchema }),
});
export const WsBarCloseSchema = z.object({
  v: z.literal(1),
  type: z.literal("bar_close"),
  ts: z.number().int(),
  seq: z.number().int(),
  data: z.object({ instrumentId: InstrumentIdSchema, interval: IntervalSchema, bar: BarSchema }),
});
export const WsBarCorrectionSchema = z.object({
  v: z.literal(1),
  type: z.literal("bar_correction"),
  ts: z.number().int(),
  seq: z.number().int(),
  data: z.object({ instrumentId: InstrumentIdSchema, interval: IntervalSchema, bar: BarSchema, reason: z.string() }),
});
export const WsIndicatorsSchema = z.object({
  v: z.literal(1),
  type: z.literal("indicators"),
  ts: z.number().int(),
  seq: z.number().int(),
  data: IndicatorSnapshotMessageSchema,
});
export const WsForecastSchema = z.object({
  v: z.literal(1),
  type: z.literal("forecast"),
  ts: z.number().int(),
  seq: z.number().int(),
  data: ForecastSchema,
});
export const WsSessionSchema = z.object({
  v: z.literal(1),
  type: z.literal("session"),
  ts: z.number().int(),
  seq: z.number().int().optional(),
  data: SessionInfoSchema,
});
export const WsHeartbeatSchema = z.object({
  v: z.literal(1),
  type: z.literal("heartbeat"),
  ts: z.number().int(),
});
export const WsErrorSchema = z.object({
  v: z.literal(1),
  type: z.literal("error"),
  ts: z.number().int(),
  id: z.string().optional(),
  data: z.object({
    code: z.string(),
    message: z.string(),
    retryable: z.boolean(),
    details: z.unknown().optional(),
  }),
});
export const WsResyncRequiredSchema = z.object({
  v: z.literal(1),
  type: z.literal("resync_required"),
  ts: z.number().int(),
  seq: z.number().int().optional(),
  data: z.object({
    instrumentId: InstrumentIdSchema,
    reason: z.string(),
    fromTs: z.number().int().optional(),
  }),
});
export const WsWatchlistQuotesSchema = z.object({
  v: z.literal(1),
  type: z.literal("watchlist_quotes"),
  ts: z.number().int(),
  data: z.object({ quotes: z.array(WatchlistQuoteSchema) }),
});
export const WsAlertEventSchema = z.object({
  v: z.literal(1),
  type: z.literal("alert_event"),
  ts: z.number().int(),
  data: AlertEventSchema,
});
export const WsServerMessageSchema = z.discriminatedUnion("type", [
  WsHelloSchema,
  WsSubscribedSchema,
  WsQuoteSchema,
  WsBarUpdateSchema,
  WsBarCloseSchema,
  WsBarCorrectionSchema,
  WsIndicatorsSchema,
  WsForecastSchema,
  WsSessionSchema,
  WsHeartbeatSchema,
  WsErrorSchema,
  WsResyncRequiredSchema,
  WsWatchlistQuotesSchema,
  WsAlertEventSchema,
]);
export type WsServerMessage = z.infer<typeof WsServerMessageSchema>;

/* ------------------------------------------------------------------ */
/* REST envelopes                                                      */
/* ------------------------------------------------------------------ */

export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
    retryable: z.boolean(),
    requestId: z.string(),
  }),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

export const SessionResponseSchema = SessionInfoSchema;
export const BarsQuerySchema = z.object({
  interval: IntervalSchema.default("1m"),
  from: z.coerce.number().int().optional(),
  to: z.coerce.number().int().optional(),
  limit: z.coerce.number().int().min(1).max(20000).default(1000),
  session: SessionSchema.default("regular"),
});
export const SearchQuerySchema = z.object({
  q: z.string().max(80).default(""),
  assetClass: AssetClassSchema.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export function ok<T>(data: T, meta?: Record<string, unknown>): { data: T; meta?: Record<string, unknown> } {
  return meta ? { data, meta } : { data };
}

export function instrumentDateKey(ts: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ts));
}

export const CONTRACT_VERSION = "1.0.0";
