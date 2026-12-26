import { closeContext, createApp, createContext } from "./app";
import { ConfigError, loadConfig } from "./config";

async function main() {
  let cfg;
  try {
    cfg = loadConfig();
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(`[config] ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
  const ctx = await createContext(cfg);
  const app = await createApp(ctx);
  const server = app.listen({ hostname: cfg.host, port: cfg.port });
  console.log(
    JSON.stringify({
      level: "info",
      msg: "livetrader_listening",
      url: `http://${cfg.host}:${cfg.port}`,
      provider: ctx.engine.getProviderStatus().providerId,
      feedLabel: ctx.engine.getProviderStatus().feedLabel,
      db: ctx.dbh.kind,
      mode: cfg.marketDataProvider === "demo" ? "demo" : "live",
    }),
  );
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(JSON.stringify({ level: "info", msg: "shutdown", signal }));
    await closeContext(ctx).catch(() => {});
    // closeContext already terminated websockets and stopped timers; exit promptly so shutdown never hangs on a socket.
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((e) => {
  console.error(`[fatal] ${e instanceof Error ? e.stack ?? e.message : String(e)}`);
  process.exit(1);
});
