import { useQuery } from "@tanstack/react-query";
import type { Instrument, SessionInfo } from "@livetrader/contracts";
import { apiGet } from "./api";

export function useInstrumentsMeta(ids: string[]) {
  const key = [...ids].sort().join(",");
  return useQuery<Record<string, { instrument: Instrument; session: SessionInfo }>>({
    queryKey: ["instrumentsMeta", key],
    enabled: ids.length > 0,
    staleTime: 300_000,
    queryFn: async () => {
      const entries = await Promise.all(
        ids.map(async (id) => {
          try {
            const data = await apiGet<{ instrument: Instrument; session: SessionInfo }>(`/api/v1/instruments/${encodeURIComponent(id)}`);
            return [id, { instrument: data.instrument, session: data.session }] as const;
          } catch {
            return null;
          }
        }),
      );
      return Object.fromEntries(entries.filter((e): e is readonly [string, { instrument: Instrument; session: SessionInfo }] => e !== null));
    },
  });
}
