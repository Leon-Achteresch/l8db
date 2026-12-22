import { useEffect } from "react";
import { maskQueryResult } from "@/features/query/query-result-masking";
import { clearLastResult, setLastResult } from "@/lib/ai/last-result";
import type { QueryResult } from "@/lib/db";
import { useActiveMasks } from "@/lib/masking-display";

const NO_COLUMNS: string[] = [];

export function useLastResultSync(
  tabId: string,
  connectionId: string | null,
  sql: string,
  result: QueryResult | null,
) {
  const { ai } = useActiveMasks(result?.columns ?? NO_COLUMNS);
  useEffect(() => {
    const masked = maskQueryResult(result, ai);
    if (masked?.columns.length) setLastResult({ owner: tabId, connectionId, sql, result: masked });
    else clearLastResult(tabId);
  }, [tabId, connectionId, sql, result, ai]);
  useEffect(() => () => clearLastResult(tabId), [tabId]);
}
