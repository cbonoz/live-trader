# ADR 0002 — Data providers, entitlements, and personal-use licensing

- Status: Accepted
- Date: 2026-12-26

## Context

The owner supplied Tiingo Starter and Alpaca credentials (an Alpaca paper-account key pair, used strictly for market-data endpoints). We verified endpoints live before building:

- **Alpaca (paper keys, Basic plan):** stock WS IEX authenticated + subscribed; stock WS SIP returned `409 insufficient subscription`; crypto WS authenticated + subscribed (`BTC/USD`); REST IEX bars include volume/VWAP; SIP history older than 15 minutes is available; `/v2/calendar`, `/v2/clock`, `/v2/assets` work. Alpaca paper-account keys work for the market-data API; they are not used for any trading endpoint by this app.
- **Tiingo (free Starter):** 24x5 consolidated derived real-time REST + WS authenticate; 1m intraday history with consolidated volume when `columns=...,volume` is requested; crypto REST/WS works; IEX venue-native WS (`thresholdLevel 5`) is not included on Starter. Free limits are 50 req/hr, 1,000 req/day, 500 symbols/month, 1 GB/month. Tiingo's own docs describe the 24x5 feed as **derived reference prices and liquidity estimates**, not official NBBO/trade tape, and self-serve plans are internal-use only.

## Decisions

1. **Alpaca is the primary real-time adapter** (`MARKET_DATA_PROVIDER=alpaca`), covering US equities/ETFs (IEX feed on Basic) and spot crypto (free 24/7 REST + WS). The UI labels Alpaca Basic precisely as **`Real-time · IEX only`** — single venue, not consolidated NBBO. Single-venue caveats are shown on Settings → Data & Licenses.
2. **Consistent IEX series:** live and historical bars for Alpaca equities both use `feed=iex` so volume/VWAP are consistent within one candle series. We do not blend delayed SIP aggregates into the IEX stream. Upgrading to Algo Trader Plus ($99/mo) switches the adapter to `feed=sip` and label `Real-time · SIP (all US exchanges)` without structural changes.
3. **Tiingo is not wired as a primary adapter in v1.** Its free-tier 24x5 derived consolidated reference price is useful as a labeled secondary cross-reference, but mixing a derived reference-price feed into the trade-driven candle series would violate the "one coherent tape" rule and complicate volume integrity. It remains documented as a future secondary/verification adapter and for deeper EOD history. `TIINGO_API_KEY` stays server-only in `.env` and is unused by the default providers.
4. **Crypto:** Alpaca crypto REST/WS (single adapter, same credentials) rather than Coinbase public WS for v1, reducing moving parts. The provider interface allows adding Coinbase later.
5. **Demo provider is the default** (`MARKET_DATA_PROVIDER=demo`): seeded deterministic tick/bar simulator on a virtual session clock so the app exercises live, closing, replay, forecasts, alerts, and analysis without keys or market hours. Prices are never labeled live.
6. **No scraping**, no TradingView data, no redistribution. Alpaca attribution and `lightweight-charts` attribution (with TradingView link) remain visible. Alerts, charts, and analysis are observation/education only.
7. **Personal-use licensing record:** each provider's entitlement metadata is returned by `getProviderStatus()` and shown on Settings → Data & Licenses without exposing credentials. License terms: Alpaca market data for personal, non-commercial use per Alpaca's Customer Agreement; Tiingo self-serve is internal use only. This app must not be made public/multi-user without new licenses and auth.
