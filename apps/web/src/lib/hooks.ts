import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { marketClient, type MarketState } from "./marketClient";

export function useMarket<T>(selector: (s: MarketState) => T): T {
  return useSyncExternalStore(
    marketClient.subscribeState,
    () => selector(marketClient.state),
    () => selector(marketClient.state),
  );
}

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function useDebounced<T>(value: T, delayMs: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), delayMs);
    return () => clearTimeout(t);
  }, [value, delayMs]);
  return v;
}

/** Keep latest value in a ref for use in callbacks without re-subscribing. */
export function useLatest<T>(value: T): { current: T } {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

export function useInterval(cb: () => void, ms: number | null): void {
  const cbRef = useLatest(cb);
  useEffect(() => {
    if (ms == null) return;
    const t = setInterval(() => cbRef.current(), ms);
    return () => clearInterval(t);
  }, [ms, cbRef]);
}

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}
