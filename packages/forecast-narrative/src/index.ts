import type { DataFreshness, Forecast, MarketPhase } from "@livetrader/contracts";

export const READ_DISCLAIMER = "Not investment advice.";

export interface ReadTechnicals {
  close?: number | null;
  vwap?: number | null;
  ema9?: number | null;
  ema21?: number | null;
  sma20?: number | null;
  sma50?: number | null;
  rsi?: number | null;
  macdHistogram?: number | null;
  atrPct?: number | null;
  bandwidth?: number | null;
  prevBandwidth?: number | null;
}

export interface ReadInput {
  timezone: string;
  freshness: DataFreshness;
  phase: MarketPhase;
  stale?: boolean;
  staleSince?: number | null;
  forecasts: Forecast[];
  lastValid?: Forecast[];
  technicals?: ReadTechnicals;
  nextUpdateAt?: number | null;
}

export interface BiasInfo {
  label: "strong upward tilt" | "modest upward tilt" | "no clear directional edge" | "modest downward tilt" | "strong downward tilt";
  coinFlip: boolean;
  direction: 1 | -1 | 0;
}

/** Probability-band vocabulary from PROMPT.md §10.7 rule 1. */
export function biasFor(probUp: number): BiasInfo {
  if (probUp >= 0.65) return { label: "strong upward tilt", coinFlip: false, direction: 1 };
  if (probUp >= 0.55) return { label: "modest upward tilt", coinFlip: false, direction: 1 };
  if (probUp > 0.45) return { label: "no clear directional edge", coinFlip: probUp >= 0.48 && probUp <= 0.52, direction: 0 };
  if (probUp > 0.35) return { label: "modest downward tilt", coinFlip: false, direction: -1 };
  return { label: "strong downward tilt", coinFlip: false, direction: -1 };
}

export function tzLabel(timezone: string): string {
  if (timezone === "America/New_York") return "ET";
  if (timezone === "UTC" || timezone === "Etc/UTC") return "UTC";
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeZoneName: "short" }).formatToParts(new Date(0));
    return parts.find((p) => p.type === "timeZoneName")?.value ?? timezone;
  } catch {
    return timezone;
  }
}

export function formatTime(ts: number, timezone: string, withSeconds = false): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    ...(withSeconds ? { second: "2-digit" as const } : {}),
    hour12: false,
  }).format(new Date(ts));
}

export function formatTimeWithZone(ts: number, timezone: string, withSeconds = false): string {
  return `${formatTime(ts, timezone, withSeconds)} ${tzLabel(timezone)}`;
}

export function reasonText(reason: string | undefined, horizonMinutes?: number): string {
  switch (reason) {
    case "market_closed":
      return "market is closed";
    case "outside_rth":
      return "outside regular trading hours";
    case "horizon_crosses_close":
      return `a ${horizonMinutes ?? ""}m horizon would cross the close`.replace("  ", " ");
    case "liquidity":
      return "unusually low liquidity";
    case "stale_data":
      return "data is stale";
    case "insufficient_features":
      return "features are unavailable";
    case "model_drift":
      return "the model is under review";
    case "disabled":
      return "forecasts are disabled";
    default:
      return reason ? reason.replace(/_/g, " ") : "no valid estimate";
  }
}

function signedPct(x: number, digits = 2): string {
  const v = x * 100;
  const sign = v > 0 ? "+" : v < 0 ? "-" : "";
  return `${sign}${Math.abs(v).toFixed(digits)}%`;
}

function priceStr(p: number, anchor: number): string {
  const digits = anchor >= 1000 ? 2 : anchor >= 1 ? 2 : 4;
  return p.toFixed(digits);
}

function pctProb(p: number): string {
  return `${Math.round(p * 100)}%`;
}

function isOk(f: Forecast): f is Forecast & { directionProbUp: number; quantiles: { p10: number; p50: number; p90: number }; anchorPrice: number } {
  return f.status === "ok" && f.directionProbUp !== null && f.quantiles !== null && f.anchorPrice !== null;
}

function nearestOf(list: Forecast[]): (Forecast & { directionProbUp: number; quantiles: { p10: number; p50: number; p90: number }; anchorPrice: number }) | null {
  const ok = list.filter(isOk).sort((a, b) => a.horizonMinutes - b.horizonMinutes);
  return ok[0] ?? null;
}

function rangeSentence(f: { horizonMinutes: number; directionProbUp: number; quantiles: { p10: number; p50: number; p90: number }; anchorPrice: number }): string {
  const low = f.anchorPrice * (1 + f.quantiles.p10);
  const high = f.anchorPrice * (1 + f.quantiles.p90);
  return `${f.horizonMinutes}m probability is ${pctProb(f.directionProbUp)} up, with an 80% range of ${signedPct(f.quantiles.p10)} to ${signedPct(f.quantiles.p90)} (${priceStr(low, f.anchorPrice)}–${priceStr(high, f.anchorPrice)}).`;
}

function trendClause(t: ReadTechnicals | undefined): string | null {
  if (!t || t.close == null || t.vwap == null) return null;
  let out = `Price is ${t.close >= t.vwap ? "above" : "below"} VWAP`;
  if (t.ema9 != null) out += ` and ${t.close >= t.ema9 ? "above" : "below"} EMA 9`;
  if (t.ema21 != null) out += ` and EMA 21`;
  if (t.sma20 != null && t.sma50 != null) out += `; SMA 20 is ${t.sma20 >= t.sma50 ? "above" : "below"} SMA 50`;
  return out;
}

function momentumClause(t: ReadTechnicals | undefined): string | null {
  if (!t || t.rsi == null) return null;
  const rsiWord = t.rsi >= 70 ? "overbought" : t.rsi <= 30 ? "oversold" : "neutral";
  const parts = [`RSI ${Math.round(t.rsi)} is ${rsiWord}`];
  if (t.macdHistogram != null) parts.push(`MACD histogram is ${t.macdHistogram >= 0 ? "positive" : "negative"}`);
  if (t.atrPct != null) parts.push(`ATR is ${t.atrPct.toFixed(2)}% of price`);
  return parts.join(", ");
}

function technicalSentence(t: ReadTechnicals | undefined): string {
  const clauses = [trendClause(t), momentumClause(t)].filter((x): x is string => Boolean(x));
  if (!clauses.length) return "";
  return `${clauses.join("; ")}.`.replace(/\.\.$/, ".");
}

function demoPrefix(freshness: DataFreshness): string {
  return freshness === "demo" ? "Demo data. " : "";
}

function abstainClause(f: Forecast): string {
  if (f.reason === "horizon_crosses_close") return `${f.horizonMinutes}m horizon would cross the close`;
  if (f.reason === "insufficient_data") return `${f.horizonMinutes}m insufficient history`;
  return `${f.horizonMinutes}m ${reasonText(f.reason, f.horizonMinutes)}`;
}

function summarizeAbstains(forecasts: Forecast[]): string {
  const notOk = forecasts.filter((f) => f.status !== "ok").sort((a, b) => a.horizonMinutes - b.horizonMinutes);
  if (!notOk.length) return "";
  return `No estimate for ${notOk.slice(0, 3).map(abstainClause).join("; ")}.`;
}

function lastValidSentence(lastValid: Forecast[] | undefined): string {
  const lv = lastValid ? nearestOf(lastValid) : null;
  if (!lv) return "";
  return `The last valid ${lv.horizonMinutes}m estimate was ${pctProb(lv.directionProbUp)} up with an 80% range of ${signedPct(lv.quantiles.p10)} to ${signedPct(lv.quantiles.p90)}.`;
}

/**
 * Deterministic "READ" narrative from computed forecast + indicator values.
 * Rules: PROMPT.md §10.7. Never add numbers that are not present in the inputs.
 */
export function generateRead(input: ReadInput): string {
  const { timezone, freshness, phase, stale, staleSince, forecasts, lastValid, technicals } = input;
  const demo = demoPrefix(freshness);
  const disclaimer = READ_DISCLAIMER;

  if (stale) {
    const lv = lastValid ? nearestOf(lastValid) : null;
    const since = staleSince != null ? ` since ${formatTimeWithZone(staleSince, timezone, true)}` : "";
    if (lv) {
      return `${demo}Data stale${since}; last forecast from ${formatTimeWithZone(lv.asOf, timezone, true)} (${pctProb(lv.directionProbUp)} up, ${lv.horizonMinutes}m, 80% range ${signedPct(lv.quantiles.p10)} to ${signedPct(lv.quantiles.p90)}). Trend and momentum readings are from the last good update and may be outdated. Next retry is automatic. ${disclaimer}`;
    }
    return `${demo}Data stale${since}; no current forecast is available. Next retry is automatic. ${disclaimer}`;
  }

  if (phase === "closed" || phase === "pre" || phase === "post") {
    const lvSentence = lastValidSentence(lastValid ?? forecasts);
    if (phase === "closed") {
      return `${demo}Market closed — forecasts resume after the open once the first 1m bar finalizes. ${lvSentence} Session indicators are final. ${disclaimer}`.replace(/\s+/g, " ").trim();
    }
    return `${demo}Market not in its regular session — forecasts resume after the open once the first 1m bar finalizes. ${lvSentence} ${disclaimer}`.replace(/\s+/g, " ").trim();
  }

  const okAll = forecasts.filter(isOk).sort((a, b) => a.horizonMinutes - b.horizonMinutes);
  const abstains = summarizeAbstains(forecasts);

  if (okAll.length === 0) {
    const allInsufficient = forecasts.length > 0 && forecasts.every((f) => f.status === "insufficient_data");
    const reasons = Array.from(new Set(forecasts.map((f) => f.reason).filter(Boolean)));
    if (allInsufficient || reasons.includes("insufficient_data")) {
      const needed = forecasts.find((f) => f.status === "insufficient_data")?.sampleSize ?? null;
      const lv = lastValidSentence(lastValid);
      const needTxt = needed != null && needed > 0 ? `needs ${needed} more bars` : "warming up";
      return `${demo}No estimate yet — warming up (${needTxt}). ${lv} ${disclaimer}`.replace(/\s+/g, " ").trim();
    }
    const lv = lastValidSentence(lastValid);
    const firstNotOk = forecasts.find((f) => f.status !== "ok");
    if (firstNotOk) {
      const h = firstNotOk.horizonMinutes;
      const rt =
        firstNotOk.reason === "horizon_crosses_close"
          ? `a ${h}m horizon would cross the close`
          : reasonText(firstNotOk.reason, h);
      const detail = firstNotOk.reason ? ` (${firstNotOk.reason})` : "";
      return `${demo}No estimate: ${rt}${detail}. ${lv} ${disclaimer}`.replace(/\s+/g, " ").trim();
    }
    return `${demo}No current forecast is available. ${lv} ${disclaimer}`.replace(/\s+/g, " ").trim();
  }

  const nearest = okAll[0]!;
  const biases = okAll.map((f) => ({ f, b: biasFor(f.directionProbUp) }));
  const first = biases[0]!.b;
  const maxH = okAll[okAll.length - 1]!.horizonMinutes;
  const sameLabel = biases.every((x) => x.b.label === first.label);
  const directional = biases.filter((x) => x.b.direction !== 0);
  const neutral = biases.filter((x) => x.b.direction === 0);
  const sameDir = directional.length > 0 && directional.every((x) => x.b.direction === directional[0]!.b.direction);

  let head: string;
  if (okAll.length === 1) {
    head = `${cap(first.label)} over ${nearest.horizonMinutes}m`;
  } else if (sameLabel) {
    head = `${cap(first.label)} across ${nearest.horizonMinutes}–${maxH}m`;
  } else if (sameDir && neutral.length > 0) {
    const firstD = directional[0]!;
    const lastD = directional[directional.length - 1]!;
    const labelPart = directional.every((x) => x.b.label === firstD.b.label)
      ? `${cap(firstD.b.label)} across ${firstD.f.horizonMinutes}–${lastD.f.horizonMinutes}m`
      : `${cap(firstD.b.label)} over ${firstD.f.horizonMinutes}m`;
    const neutralPart = neutral.map(({ f, b }) => `${f.horizonMinutes}m ${b.coinFlip ? "near a coin flip" : b.label}`);
    head = `${labelPart}; ${neutralPart.join(", ")}`;
  } else if (sameDir) {
    // Same direction but different strength: describe the nearest horizon and note range.
    head = `${cap(first.label)} over ${nearest.horizonMinutes}m, holding the same direction across ${maxH}m`;
  } else {
    const others = biases.slice(1).map(({ f, b }) => `${f.horizonMinutes}m ${b.coinFlip ? "near a coin flip" : b.label}`);
    head = `${cap(first.label)} over ${nearest.horizonMinutes}m; mixed horizon readings (${others.join(", ")})`;
  }
  if (abstains) head += `. ${abstains.replace(/\.$/, "")}`;

  const range = rangeSentence(nearest);
  const tech = technicalSentence(technicals);
  let next: string;
  if (input.nextUpdateAt != null) {
    next = `Next update at ${formatTimeWithZone(input.nextUpdateAt, timezone)} (bar close).`;
  } else {
    next = `Next update at the next bar close.`;
  }
  const body = [head + ".", range, tech, next].filter(Boolean).join(" ").replace(/\s+/g, " ").trim();
  const text = `${demo}${body} ${disclaimer}`;
  return text;
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Plain text for the COPY button: includes as-of, model/version, and disclaimer. */
export function buildReadCopyText(input: ReadInput, readText: string): string {
  const parts = [`READ · as of ${formatTimeWithZone(input.nextUpdateAt ?? input.forecasts[0]?.asOf ?? Date.now(), input.timezone, true)}`];
  const ok = input.forecasts.find(isOk);
  if (ok) parts.push(`Model: ${ok.modelKey} ${ok.modelVersion}`);
  else if (input.forecasts[0]) parts.push(`Model: ${input.forecasts[0].modelKey} ${input.forecasts[0].modelVersion}`);
  return `${readText}\n\n${parts.join(" · ")}\nGenerated ${new Date(input.nextUpdateAt ?? 0).toISOString()} · Simulated / educational. ${READ_DISCLAIMER}`;
}
