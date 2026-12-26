import type { AssetClass, Bar, DataFreshness, Instrument, Interval, ProviderEntitlement, ProviderStatus, Quote } from "@livetrader/contracts";

export interface TradeTick {
  instrumentId: string;
  ts: number;
  price: number;
  size: number;
  id?: string;
}

export interface QuoteTick {
  instrumentId: string;
  ts: number;
  last?: number;
  bid?: number;
  ask?: number;
  bidSize?: number;
  askSize?: number;
}

export type MarketEvent =
  | { type: "trade"; tick: TradeTick }
  | { type: "quote"; tick: QuoteTick }
  | { type: "status"; status: ProviderStatus };

export interface BarRequest {
  instrumentId: string;
  interval: Interval;
  from?: number;
  to?: number;
  limit?: number;
  /** Session filter. v1 adapters return regular-session bars by default. */
  session?: "regular" | "extended" | "all";
}

export interface MarketDataProvider {
  readonly id: string;
  readonly entitlement: ProviderEntitlement;
  readonly freshness: DataFreshness;
  init(): Promise<void>;
  close(): Promise<void>;
  /** Market clock (virtual session clock for Demo Mode; wall clock for live providers). */
  now(): number;
  searchInstruments(query: string, assetClass?: AssetClass, limit?: number): Promise<Instrument[]>;
  getInstrument(instrumentId: string): Promise<Instrument | null>;
  listInstruments(): Promise<Instrument[]>;
  getBars(req: BarRequest): Promise<Bar[]>;
  getSnapshot(instrumentId: string): Promise<Quote | null>;
  /** Declaratively set the realtime symbol set; adapters reconcile subscriptions. */
  setSubscriptions(instrumentIds: string[]): Promise<void>;
  onEvent(handler: (event: MarketEvent) => void): () => void;
  getStatus(): ProviderStatus;
}
