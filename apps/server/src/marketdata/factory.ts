import type { AppConfig } from "../config";
import { AlpacaProvider } from "./alpaca";
import { DemoProvider } from "./demo";
import type { MarketDataProvider } from "./types";

export function createProvider(cfg: AppConfig): MarketDataProvider {
  if (cfg.marketDataProvider === "alpaca") {
    if (!cfg.alpacaApiKey || !cfg.alpacaApiSecret) {
      throw new Error("Alpaca provider selected without credentials");
    }
    return new AlpacaProvider({
      apiKey: cfg.alpacaApiKey,
      apiSecret: cfg.alpacaApiSecret,
      tradingBase: cfg.alpacaEndpoint,
      dataBase: cfg.alpacaDataEndpoint,
    });
  }
  return new DemoProvider({
    seed: cfg.demoSeed,
    scenario: cfg.demoScenario,
    virtualStart: cfg.demoVirtualStart,
    speed: cfg.demoVirtualSpeed,
  });
}
