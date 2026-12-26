CREATE TABLE "alert_events" (
	"id" text PRIMARY KEY NOT NULL,
	"alert_id" text NOT NULL,
	"instrument_id" text NOT NULL,
	"kind" text NOT NULL,
	"triggered_at" bigint NOT NULL,
	"trigger_ts" bigint NOT NULL,
	"trigger_price" double precision NOT NULL,
	"context" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dedupe_key" text NOT NULL,
	"message" text NOT NULL,
	"delivered_at" bigint
);
--> statement-breakpoint
CREATE TABLE "alerts" (
	"id" text PRIMARY KEY NOT NULL,
	"instrument_id" text NOT NULL,
	"kind" text NOT NULL,
	"params" jsonb NOT NULL,
	"one_shot" boolean DEFAULT true NOT NULL,
	"cooldown_sec" integer DEFAULT 60 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"rule_text" text NOT NULL,
	"created_at" bigint NOT NULL,
	"triggered_at" bigint,
	"expires_at" bigint
);
--> statement-breakpoint
CREATE TABLE "audit_events" (
	"id" text PRIMARY KEY NOT NULL,
	"action" text NOT NULL,
	"actor" text DEFAULT 'owner' NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bars" (
	"instrument_id" text NOT NULL,
	"interval" text NOT NULL,
	"t" bigint NOT NULL,
	"o" double precision NOT NULL,
	"h" double precision NOT NULL,
	"l" double precision NOT NULL,
	"c" double precision NOT NULL,
	"v" double precision NOT NULL,
	"session" text DEFAULT 'regular' NOT NULL,
	"is_closed" boolean DEFAULT true NOT NULL,
	"source" text DEFAULT 'aggregated' NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "bars_instrument_id_interval_t_pk" PRIMARY KEY("instrument_id","interval","t")
);
--> statement-breakpoint
CREATE TABLE "drawings" (
	"id" text PRIMARY KEY NOT NULL,
	"instrument_id" text NOT NULL,
	"kind" text NOT NULL,
	"points" jsonb NOT NULL,
	"style" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"locked" boolean DEFAULT false NOT NULL,
	"visible" boolean DEFAULT true NOT NULL,
	"z_index" integer DEFAULT 1 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forecast_outcomes" (
	"forecast_id" text PRIMARY KEY NOT NULL,
	"realized_return" double precision NOT NULL,
	"direction_correct" boolean NOT NULL,
	"inside_p10_p90" boolean NOT NULL,
	"scored_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "forecasts" (
	"id" text PRIMARY KEY NOT NULL,
	"instrument_id" text NOT NULL,
	"interval" text NOT NULL,
	"as_of" bigint NOT NULL,
	"horizon_minutes" integer NOT NULL,
	"model_key" text NOT NULL,
	"model_version" text NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"anchor_price" double precision,
	"direction_prob_up" double precision,
	"expected_return_bps" double precision,
	"p10" double precision,
	"p50" double precision,
	"p90" double precision,
	"is_intrabar" boolean DEFAULT false NOT NULL,
	"training_cutoff" bigint,
	"sample_size" integer,
	"fallback" boolean DEFAULT false NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "instrument_aliases" (
	"alias" text NOT NULL,
	"instrument_id" text NOT NULL,
	CONSTRAINT "instrument_aliases_alias_instrument_id_pk" PRIMARY KEY("alias","instrument_id")
);
--> statement-breakpoint
CREATE TABLE "instruments" (
	"id" text PRIMARY KEY NOT NULL,
	"symbol" text NOT NULL,
	"name" text NOT NULL,
	"asset_class" text NOT NULL,
	"exchange" text NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"timezone" text NOT NULL,
	"tick_size" double precision NOT NULL,
	"tradable" boolean DEFAULT true NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "layouts" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"indicators" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"chart_type" text DEFAULT 'candles' NOT NULL,
	"show_volume" boolean DEFAULT true NOT NULL,
	"show_forecast_cone" boolean DEFAULT true NOT NULL,
	"log_scale" boolean DEFAULT false NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_registry" (
	"model_version" text PRIMARY KEY NOT NULL,
	"model_key" text NOT NULL,
	"asset_class" text NOT NULL,
	"interval" text NOT NULL,
	"status" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"artifact_path" text,
	"artifact_hash" text,
	"feature_schema_version" text DEFAULT 'v1' NOT NULL,
	"training_cutoff" bigint,
	"metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"limitations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"evaluation_window" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" bigint NOT NULL,
	"promoted_at" bigint
);
--> statement-breakpoint
CREATE TABLE "paper_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"mode" text NOT NULL,
	"session_key" text DEFAULT 'live' NOT NULL,
	"starting_balance" text NOT NULL,
	"cash" text NOT NULL,
	"realized_pnl" text NOT NULL,
	"reset_epoch" integer DEFAULT 1 NOT NULL,
	"created_at" bigint NOT NULL,
	"reset_at" bigint
);
--> statement-breakpoint
CREATE TABLE "paper_fills" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"account_id" text NOT NULL,
	"instrument_id" text NOT NULL,
	"side" text NOT NULL,
	"qty" text NOT NULL,
	"price" text NOT NULL,
	"notional" text NOT NULL,
	"fee" text NOT NULL,
	"slippage_bps" double precision NOT NULL,
	"filled_at" bigint NOT NULL,
	"quote_ts" bigint,
	"basis" text NOT NULL,
	"reset_epoch" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "paper_ledger_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"order_id" text,
	"fill_id" text,
	"type" text NOT NULL,
	"amount" text NOT NULL,
	"qty" text,
	"price" text,
	"balance_after" text NOT NULL,
	"reset_epoch" integer DEFAULT 1 NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "paper_orders" (
	"id" text PRIMARY KEY NOT NULL,
	"account_id" text NOT NULL,
	"instrument_id" text NOT NULL,
	"side" text NOT NULL,
	"qty" text NOT NULL,
	"type" text DEFAULT 'market' NOT NULL,
	"status" text NOT NULL,
	"reject_code" text,
	"reject_message" text,
	"idempotency_key" text NOT NULL,
	"reset_epoch" integer DEFAULT 1 NOT NULL,
	"submitted_at" bigint NOT NULL,
	"filled_at" bigint
);
--> statement-breakpoint
CREATE TABLE "paper_positions" (
	"account_id" text NOT NULL,
	"instrument_id" text NOT NULL,
	"qty" text NOT NULL,
	"avg_cost" text NOT NULL,
	"realized_pnl" text DEFAULT '0' NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "paper_positions_account_id_instrument_id_pk" PRIMARY KEY("account_id","instrument_id")
);
--> statement-breakpoint
CREATE TABLE "recap_events" (
	"id" text PRIMARY KEY NOT NULL,
	"instrument_id" text NOT NULL,
	"session_date" text NOT NULL,
	"interval" text NOT NULL,
	"ts" bigint NOT NULL,
	"kind" text NOT NULL,
	"rule_id" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "watchlist_items" (
	"watchlist_id" text NOT NULL,
	"instrument_id" text NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "watchlist_items_watchlist_id_position_pk" PRIMARY KEY("watchlist_id","position")
);
--> statement-breakpoint
CREATE TABLE "watchlists" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"sort" text DEFAULT 'manual' NOT NULL,
	"updated_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "alert_events" ADD CONSTRAINT "alert_events_alert_id_alerts_id_fk" FOREIGN KEY ("alert_id") REFERENCES "public"."alerts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_fills" ADD CONSTRAINT "paper_fills_order_id_paper_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."paper_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_orders" ADD CONSTRAINT "paper_orders_account_id_paper_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."paper_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "alert_events_dedupe" ON "alert_events" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "alert_events_alert_idx" ON "alert_events" USING btree ("alert_id","triggered_at");--> statement-breakpoint
CREATE INDEX "bars_lookup_idx" ON "bars" USING btree ("instrument_id","interval","t");--> statement-breakpoint
CREATE UNIQUE INDEX "forecasts_unique" ON "forecasts" USING btree ("instrument_id","interval","as_of","horizon_minutes","model_version");--> statement-breakpoint
CREATE INDEX "forecasts_lookup_idx" ON "forecasts" USING btree ("instrument_id","interval","horizon_minutes","as_of");--> statement-breakpoint
CREATE UNIQUE INDEX "paper_accounts_mode_session" ON "paper_accounts" USING btree ("mode","session_key");--> statement-breakpoint
CREATE INDEX "paper_ledger_account_idx" ON "paper_ledger_entries" USING btree ("account_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "paper_orders_idem" ON "paper_orders" USING btree ("account_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "recap_events_unique" ON "recap_events" USING btree ("instrument_id","session_date","interval","rule_id","ts");--> statement-breakpoint
CREATE UNIQUE INDEX "watchlist_items_unique" ON "watchlist_items" USING btree ("watchlist_id","instrument_id");