export interface OhlcvBar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export type ParamValue = number | string | boolean;
export type IndicatorParams = Record<string, ParamValue>;

export interface IndicatorContext {
  /** IANA timezone used to anchor session-scoped indicators (VWAP, Volume Profile, Pivots). */
  timezone?: string;
}

export type IndicatorStateLabel = "bullish" | "bearish" | "neutral" | "overbought" | "oversold" | "warming_up";

export interface IndicatorMeta {
  id: string;
  name: string;
  pane: "overlay" | "oscillator";
  defaults: IndicatorParams;
  outputs: string[];
  format: "price" | "percent" | "ratio" | "volume" | "index";
  description: string;
  /** Minimum number of bars before the primary output is non-null. */
  warmup: (params: IndicatorParams) => number;
  state?: (latest: Record<string, number | null>, previous?: Record<string, number | null>) => IndicatorStateLabel;
  levels?: number[];
  keyOf?: (params: IndicatorParams) => string;
  keyParams?: string[];
}

export interface IndicatorComputation {
  values: Record<string, (number | null)[]>;
  meta?: Record<string, unknown>;
}

export interface LatestValues {
  values: Record<string, number | null>;
  includesFormingBar: boolean;
  asOf: number | null;
}

export interface IndicatorStateful {
  readonly meta: IndicatorDef;
  readonly params: IndicatorParams;
  update(closedBar: OhlcvBar, formingBar?: OhlcvBar | null): LatestValues;
  snapshot(): LatestValues;
}

export interface IndicatorDef extends IndicatorMeta {
  compute(bars: OhlcvBar[], params?: IndicatorParams, ctx?: IndicatorContext): IndicatorComputation;
  createState(params?: IndicatorParams, ctx?: IndicatorContext): IndicatorStateful;
}

export type IndicatorRegistry = Record<string, IndicatorDef>;
