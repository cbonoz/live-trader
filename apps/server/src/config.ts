import { z } from "zod";

const boolFromString = z
  .union([z.boolean(), z.string()])
  .transform((v) => (typeof v === "boolean" ? v : ["1", "true", "yes", "on"].includes(v.toLowerCase())));

const EnvSchema = z.object({
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4310),
  APP_TIMEZONE: z.string().default("America/New_York"),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error", "silent"]).default("info"),

  MARKET_DATA_PROVIDER: z.enum(["demo", "alpaca"]).default("demo"),
  ALPACA_ENDPOINT: z.string().url().default("https://paper-api.alpaca.markets/v2"),
  ALPACA_DATA_ENDPOINT: z.string().url().default("https://data.alpaca.markets"),
  ALPACA_API_KEY: z.string().optional(),
  ALPACA_API_SECRET: z.string().optional(),
  TIINGO_API_KEY: z.string().optional(),

  DATABASE_URL: z.string().optional(),
  PGLITE_DIR: z.string().default("./data/pglite"),
  MIGRATIONS_FOLDER: z.string().optional(),

  FORECAST_ENABLED: boolFromString.default(true),
  FORECAST_INTRABAR_ENABLED: boolFromString.default(false),
  FORECAST_MODEL_MODE: z.enum(["baseline", "ml_if_champion"]).default("baseline"),
  ML_SERVICE_URL: z.string().url().default("http://127.0.0.1:8010"),
  ML_TIMEOUT_MS: z.coerce.number().int().min(50).max(10_000).default(800),


  DEMO_SEED: z.coerce.number().int().default(42),
  DEMO_VIRTUAL_START: z.string().optional(),
  DEMO_VIRTUAL_SPEED: z.coerce.number().positive().max(60).default(1),
  DEMO_SCENARIO: z.enum(["open", "closed", "premarket"]).default("open"),

  DEFAULT_INSTRUMENT: z.string().default("us_equity:SPY"),
  DEFAULT_WATCHLIST: z.string().default("us_equity:SPY,us_equity:QQQ,crypto_spot:BTC-USD"),

  WEB_DIST_DIR: z.string().optional(),
  DISABLE_WS_ORIGIN_CHECK: boolFromString.default(false),
});

export type AppConfig = {
  host: string;
  port: number;
  appTimezone: string;
  logLevel: "debug" | "info" | "warn" | "error" | "silent";
  marketDataProvider: "demo" | "alpaca";
  alpacaEndpoint: string;
  alpacaDataEndpoint: string;
  alpacaApiKey?: string;
  alpacaApiSecret?: string;
  tiingoApiKey?: string;
  databaseUrl?: string;
  pgliteDir: string;
  migrationsFolder: string;
  forecastEnabled: boolean;
  forecastIntrabarEnabled: boolean;
  forecastModelMode: "baseline" | "ml_if_champion";
  mlServiceUrl: string;
  mlTimeoutMs: number;
  demoSeed: number;
  demoVirtualStart?: string;
  demoVirtualSpeed: number;
  demoScenario: "open" | "closed" | "premarket";
  defaultInstrument: string;
  defaultWatchlist: string[];
  webDistDir: string;
  disableWsOriginCheck: boolean;
};

export class ConfigError extends Error {}

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  // Treat empty strings as undefined so .env placeholders don't count as credentials.
  const cleaned: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) cleaned[k] = v === "" ? undefined : v;
  const parsed = EnvSchema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new ConfigError(`Invalid environment configuration: ${issues}`);
  }
  const e = parsed.data;
  const cfg: AppConfig = {
    host: e.HOST,
    port: e.PORT,
    appTimezone: e.APP_TIMEZONE,
    logLevel: e.LOG_LEVEL,
    marketDataProvider: e.MARKET_DATA_PROVIDER,
    alpacaEndpoint: e.ALPACA_ENDPOINT,
    alpacaDataEndpoint: e.ALPACA_DATA_ENDPOINT,
    alpacaApiKey: e.ALPACA_API_KEY,
    alpacaApiSecret: e.ALPACA_API_SECRET,
    tiingoApiKey: e.TIINGO_API_KEY,
    databaseUrl: e.DATABASE_URL,
    pgliteDir: e.PGLITE_DIR,
    migrationsFolder: e.MIGRATIONS_FOLDER ?? (import.meta.dir ? `${import.meta.dir}/../drizzle` : "./apps/server/drizzle"),
    forecastEnabled: e.FORECAST_ENABLED,
    forecastIntrabarEnabled: e.FORECAST_INTRABAR_ENABLED,
    forecastModelMode: e.FORECAST_MODEL_MODE,
    mlServiceUrl: e.ML_SERVICE_URL,
    mlTimeoutMs: e.ML_TIMEOUT_MS,
    demoSeed: e.DEMO_SEED,
    demoVirtualStart: e.DEMO_VIRTUAL_START,
    demoVirtualSpeed: e.DEMO_VIRTUAL_SPEED,
    demoScenario: e.DEMO_SCENARIO,
    defaultInstrument: e.DEFAULT_INSTRUMENT,
    defaultWatchlist: e.DEFAULT_WATCHLIST.split(",").map((s) => s.trim()).filter(Boolean),
    webDistDir: e.WEB_DIST_DIR ?? (import.meta.dir ? `${import.meta.dir}/../../web/dist` : "./apps/web/dist"),
    disableWsOriginCheck: e.DISABLE_WS_ORIGIN_CHECK,
  };
  if (cfg.marketDataProvider === "alpaca") {
    if (!cfg.alpacaApiKey || !cfg.alpacaApiSecret) {
      throw new ConfigError(
        "MARKET_DATA_PROVIDER=alpaca requires ALPACA_API_KEY and ALPACA_API_SECRET. Refusing to silently fall back to Demo Mode.",
      );
    }
  }
  return cfg;
}

/** Redact secrets from anything that might be logged. */
export function redactSecrets(value: unknown, cfg?: Pick<AppConfig, "alpacaApiKey" | "alpacaApiSecret" | "tiingoApiKey">): unknown {
  const secrets = [cfg?.alpacaApiKey, cfg?.alpacaApiSecret, cfg?.tiingoApiKey, process.env.ALPACA_API_SECRET, process.env.TIINGO_API_KEY].filter(
    (s): s is string => typeof s === "string" && s.length >= 4,
  );
  const scrub = (v: unknown): unknown => {
    if (typeof v === "string") {
      let out = v;
      for (const s of secrets) out = out.split(s).join("***");
      return out.replace(/(APCA-API-SECRET-KEY["']?\s*[:=]\s*["']?)[^"'\s,}]+/gi, "$1***").replace(/(token=)[^&\s]+/gi, "$1***");
    }
    if (Array.isArray(v)) return v.map(scrub);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, val]) => [k, scrub(val)]));
    return v;
  };
  return scrub(value);
}
