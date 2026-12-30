import { useEffect, useState } from "react";
import {
  recordPerformance,
  type SearchResult,
  type SearchSource,
  searchSample,
} from "@/lib/telemetry";

const MIN_QUERY = 2;

export function createSearchOutcome(initial: string, record: (result: SearchResult) => void) {
  let searching = false;
  let found = 0;
  let last = "";
  let decided: SearchResult | null = null;
  const end = () => {
    if (!searching) return;
    searching = false;
    record(decided ?? (found > 0 ? "abandoned" : "empty"));
    decided = null;
  };
  return {
    update: (query: string, hits: number) => {
      if (query.trim().length < MIN_QUERY || (!searching && query === initial)) return end();
      if (query !== last) decided = null;
      last = query;
      searching = true;
      found = hits;
    },
    decide: (result: SearchResult) => {
      if (searching) decided = result;
    },
    end,
  };
}

export function useSearchOutcome(source: SearchSource, query: string, hits: number) {
  const [outcome] = useState(() =>
    createSearchOutcome(query, (result) => recordPerformance([searchSample(source, result)])),
  );
  useEffect(() => outcome.update(query, hits), [outcome, query, hits]);
  useEffect(() => outcome.end, [outcome]);
  return outcome.decide;
}
