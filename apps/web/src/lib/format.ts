import type { Instrument, MarketPhase, SessionLabel } from "@livetrader/contracts";

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}

export function tzForInstrument(inst: Pick<Instrument, "assetClass" | "timezone"> | null | undefined): string {
  if (!inst) return "America/New_York";
  return inst.assetClass === "crypto_spot" ? "UTC" : inst.timezone;
}

export function tzLabelShort(inst: Pick<Instrument, "assetClass" | "timezone"> | null | undefined): string {
  const tz = tzForInstrument(inst);
  if (tz === "America/New_York") return "ET";
  if (tz === "UTC") return "UTC";
  return tz.split("/").pop() ?? tz;
}

export function priceDigits(tickSize: number): number {
  if (tickSize >= 0.01) return 2;
  if (tickSize >= 0.001) return 3;
  return 4;
}

export function fmtPrice(price: number | null | undefined, tickSize = 0.01): string {
  if (price == null || !Number.isFinite(price)) return "—";
  return price.toFixed(priceDigits(tickSize));
}

export function fmtSignedPrice(v: number | null | undefined, tickSize = 0.01): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const digits = priceDigits(tickSize);
  return `${v > 0 ? "+" : v < 0 ? "-" : ""}${Math.abs(v).toFixed(digits)}`;
}

export function fmtPct(v: number | null | undefined, digits = 2, signed = true): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const sign = signed && v > 0 ? "+" : "";
  return `${sign}${v.toFixed(digits)}%`;
}

export function fmtRatioPct(v: number | null | undefined, digits = 2, signed = true): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return fmtPct(v * 100, digits, signed);
}

export function fmtSignedPriceMove(v: number | null | undefined, tickSize = 0.01): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v > 0 ? "+" : v < 0 ? "-" : ""}$${Math.abs(v).toFixed(priceDigits(tickSize))}`;
}

export function fmtVolume(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `${(v / 1e3).toFixed(1)}K`;
  return abs >= 10 ? String(Math.round(v)) : v.toFixed(2);
}

export function fmtNum(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return v.toFixed(digits);
}

export function fmtTime(ts: number | null | undefined, tz: string, withSeconds = false): string {
  if (ts == null) return "—";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    hour: "2-digit",
    minute: "2-digit",
    ...(withSeconds ? { second: "2-digit" as const } : {}),
    hour12: false,
  }).format(new Date(ts));
}

export function fmtDate(ts: number | null | undefined, tz: string): string {
  if (ts == null) return "—";
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric" }).format(new Date(ts));
}

export function fmtDateTime(ts: number | null | undefined, tz: string): string {
  if (ts == null) return "—";
  return `${fmtDate(ts, tz)} ${fmtTime(ts, tz)}`;
}

export function fmtClockShort(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

export function fmtCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function relTime(ts: number | null | undefined, now: number): string {
  if (ts == null) return "—";
  const diff = Math.max(0, now - ts);
  if (diff < 1000) return "just now";
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s ago`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  return `${Math.floor(diff / 3_600_000)}h ago`;
}

export function sessionLabelText(label: SessionLabel): string {
  switch (label) {
    case "RTH":
      return "RTH";
    case "PRE":
      return "PRE";
    case "AH":
      return "AH";
    case "CLOSED":
      return "CLOSED";
    case "24/7":
      return "24/7";
  }
}

export function phaseToLabel(phase: MarketPhase): string {
  switch (phase) {
    case "open":
      return "OPEN";
    case "pre":
      return "PRE-MARKET";
    case "post":
      return "AFTER-HOURS";
    case "closed":
      return "CLOSED";
    case "24/7":
      return "24/7";
  }
}

export function freshnessLabel(freshness: string, providerLabel: string): string {
  if (freshness === "demo") return "Demo · simulated";
  if (freshness === "delayed") return "Delayed";
  if (freshness === "eod") return "EOD";
  return providerLabel;
}

export function directionGlyph(dir: "up" | "down" | "flat"): string {
  return dir === "up" ? "▲" : dir === "down" ? "▼" : "●";
}

export function changeTextClass(v: number | null | undefined, colorBlind = false): string {
  if (v == null || v === 0) return "text-[#8FA0B3]";
  if (colorBlind) return v > 0 ? "text-[#4CC3FF]" : "text-[#FF9F43]";
  return v > 0 ? "text-[#1FCB8A]" : "text-[#F0525B]";
}

export function intervalLabel(interval: string): string {
  if (interval === "1h") return "1H";
  if (interval === "1d") return "1D";
  return interval.toUpperCase();
}
