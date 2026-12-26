import {
  bigint,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";

type Json = Record<string, unknown>;

export const instruments = pgTable("instruments", {
  id: text("id").primaryKey(),
  symbol: text("symbol").notNull(),
  name: text("name").notNull(),
  assetClass: text("asset_class").notNull(),
  exchange: text("exchange").notNull(),
  currency: text("currency").notNull().default("USD"),
  timezone: text("timezone").notNull(),
  tickSize: doublePrecision("tick_size").notNull(),
  tradable: boolean("tradable").notNull().default(true),
  metadata: jsonb("metadata").$type<Json>().notNull().default({}),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});

export const instrumentAliases = pgTable(
  "instrument_aliases",
  {
    alias: text("alias").notNull(),
    instrumentId: text("instrument_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.alias, t.instrumentId] })],
);

export const bars = pgTable(
  "bars",
  {
    instrumentId: text("instrument_id").notNull(),
    interval: text("interval").notNull(),
    t: bigint("t", { mode: "number" }).notNull(),
    o: doublePrecision("o").notNull(),
    h: doublePrecision("h").notNull(),
    l: doublePrecision("l").notNull(),
    c: doublePrecision("c").notNull(),
    v: doublePrecision("v").notNull(),
    session: text("session").notNull().default("regular"),
    isClosed: boolean("is_closed").notNull().default(true),
    source: text("source").notNull().default("aggregated"),
    updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.instrumentId, t.interval, t.t] }), index("bars_lookup_idx").on(t.instrumentId, t.interval, t.t)],
);

export const drawings = pgTable("drawings", {
  id: text("id").primaryKey(),
  instrumentId: text("instrument_id").notNull(),
  kind: text("kind").notNull(),
  points: jsonb("points").$type<Array<{ time: number; price: number }>>().notNull(),
  style: jsonb("style").$type<Json>().notNull().default({}),
  locked: boolean("locked").notNull().default(false),
  visible: boolean("visible").notNull().default(true),
  zIndex: integer("z_index").notNull().default(1),
  version: integer("version").notNull().default(1),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});

export const layouts = pgTable("layouts", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  indicators: jsonb("indicators").$type<Array<Record<string, unknown>>>().notNull().default([]),
  chartType: text("chart_type").notNull().default("candles"),
  showVolume: boolean("show_volume").notNull().default(true),
  showForecastCone: boolean("show_forecast_cone").notNull().default(true),
  logScale: boolean("log_scale").notNull().default(false),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});

export const watchlists = pgTable("watchlists", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  sort: text("sort").notNull().default("manual"),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});

export const watchlistItems = pgTable(
  "watchlist_items",
  {
    watchlistId: text("watchlist_id").notNull(),
    instrumentId: text("instrument_id").notNull(),
    position: integer("position").notNull(),
  },
  (t) => [primaryKey({ columns: [t.watchlistId, t.position] }), uniqueIndex("watchlist_items_unique").on(t.watchlistId, t.instrumentId)],
);

export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<unknown>().notNull(),
  updatedAt: bigint("updated_at", { mode: "number" }).notNull(),
});

export const forecasts = pgTable(
  "forecasts",
  {
    id: text("id").primaryKey(),
    instrumentId: text("instrument_id").notNull(),
    interval: text("interval").notNull(),
    asOf: bigint("as_of", { mode: "number" }).notNull(),
    horizonMinutes: integer("horizon_minutes").notNull(),
    modelKey: text("model_key").notNull(),
    modelVersion: text("model_version").notNull(),
    status: text("status").notNull(),
    reason: text("reason"),
    anchorPrice: doublePrecision("anchor_price"),
    directionProbUp: doublePrecision("direction_prob_up"),
    expectedReturnBps: doublePrecision("expected_return_bps"),
    p10: doublePrecision("p10"),
    p50: doublePrecision("p50"),
    p90: doublePrecision("p90"),
    isIntrabar: boolean("is_intrabar").notNull().default(false),
    trainingCutoff: bigint("training_cutoff", { mode: "number" }),
    sampleSize: integer("sample_size"),
    fallback: boolean("fallback").notNull().default(false),
    createdAt: bigint("created_at", { mode: "number" }).notNull(),
  },
  (t) => [
    uniqueIndex("forecasts_unique").on(t.instrumentId, t.interval, t.asOf, t.horizonMinutes, t.modelVersion),
    index("forecasts_lookup_idx").on(t.instrumentId, t.interval, t.horizonMinutes, t.asOf),
  ],
);

export const forecastOutcomes = pgTable("forecast_outcomes", {
  forecastId: text("forecast_id").primaryKey(),
  realizedReturn: doublePrecision("realized_return").notNull(),
  directionCorrect: boolean("direction_correct").notNull(),
  insideP10P90: boolean("inside_p10_p90").notNull(),
  scoredAt: bigint("scored_at", { mode: "number" }).notNull(),
});

export const modelRegistry = pgTable("model_registry", {
  modelVersion: text("model_version").primaryKey(),
  modelKey: text("model_key").notNull(),
  assetClass: text("asset_class").notNull(),
  interval: text("interval").notNull(),
  status: text("status").notNull(),
  description: text("description").notNull().default(""),
  artifactPath: text("artifact_path"),
  artifactHash: text("artifact_hash"),
  featureSchemaVersion: text("feature_schema_version").notNull().default("v1"),
  trainingCutoff: bigint("training_cutoff", { mode: "number" }),
  metrics: jsonb("metrics").$type<Json>().notNull().default({}),
  limitations: jsonb("limitations").$type<string[]>().notNull().default([]),
  evaluationWindow: jsonb("evaluation_window").$type<Json>().notNull().default({}),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  promotedAt: bigint("promoted_at", { mode: "number" }),
});

export const recapEventsTable = pgTable(
  "recap_events",
  {
    id: text("id").primaryKey(),
    instrumentId: text("instrument_id").notNull(),
    sessionDate: text("session_date").notNull(),
    interval: text("interval").notNull(),
    ts: bigint("ts", { mode: "number" }).notNull(),
    kind: text("kind").notNull(),
    ruleId: text("rule_id").notNull(),
    payload: jsonb("payload").$type<Json>().notNull().default({}),
  },
  (t) => [uniqueIndex("recap_events_unique").on(t.instrumentId, t.sessionDate, t.interval, t.ruleId, t.ts)],
);

export const alerts = pgTable("alerts", {
  id: text("id").primaryKey(),
  instrumentId: text("instrument_id").notNull(),
  kind: text("kind").notNull(),
  params: jsonb("params").$type<Record<string, unknown>>().notNull(),
  oneShot: boolean("one_shot").notNull().default(true),
  cooldownSec: integer("cooldown_sec").notNull().default(60),
  status: text("status").notNull().default("active"),
  ruleText: text("rule_text").notNull(),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
  triggeredAt: bigint("triggered_at", { mode: "number" }),
  expiresAt: bigint("expires_at", { mode: "number" }),
});

export const alertEvents = pgTable(
  "alert_events",
  {
    id: text("id").primaryKey(),
    alertId: text("alert_id")
      .notNull()
      .references(() => alerts.id, { onDelete: "cascade" }),
    instrumentId: text("instrument_id").notNull(),
    kind: text("kind").notNull(),
    triggeredAt: bigint("triggered_at", { mode: "number" }).notNull(),
    triggerTs: bigint("trigger_ts", { mode: "number" }).notNull(),
    triggerPrice: doublePrecision("trigger_price").notNull(),
    context: jsonb("context").$type<Json>().notNull().default({}),
    dedupeKey: text("dedupe_key").notNull(),
    message: text("message").notNull(),
    deliveredAt: bigint("delivered_at", { mode: "number" }),
  },
  (t) => [uniqueIndex("alert_events_dedupe").on(t.dedupeKey), index("alert_events_alert_idx").on(t.alertId, t.triggeredAt)],
);

export const auditEvents = pgTable("audit_events", {
  id: text("id").primaryKey(),
  action: text("action").notNull(),
  actor: text("actor").notNull().default("owner"),
  payload: jsonb("payload").$type<Json>().notNull().default({}),
  createdAt: bigint("created_at", { mode: "number" }).notNull(),
});
