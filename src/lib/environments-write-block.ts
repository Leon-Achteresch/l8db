import {
  type EnvironmentTarget,
  isProductionLocked,
  PRODUCTION_LOCK_MESSAGE,
} from "@/lib/environments-core";
import { writesData } from "@/lib/sql-safety";

export function productionWriteBlock(
  connection: (EnvironmentTarget & { id: string }) | null | undefined,
  sql: string | null,
): string | null {
  if (!isProductionLocked(connection)) return null;
  if (sql !== null && !writesData(sql, connection?.kind)) return null;
  return PRODUCTION_LOCK_MESSAGE;
}
