import { createContext } from "react";
import type { ColumnProfile } from "@/lib/column-profile";
import type { DatabaseKind } from "@/lib/db";
import type { GridColumnKind } from "@/lib/grid-cell-format";
import type { NumberDisplayOptions } from "@/lib/number-display";
import type { TableStyle } from "@/lib/table-style";
import type { TimestampOptions } from "@/lib/timestamp-display";

export type GridColumnStyle = {
  dataType?: string;
  kind: GridColumnKind;
  numeric: boolean;
  primaryKey: boolean;
  categorical: boolean;
  categoryColors: ReadonlyMap<string, number> | null;
  profile: ColumnProfile | null;
};

export type GridStyle = {
  databaseKind?: DatabaseKind;
  style: TableStyle;
  columns: ReadonlyMap<string, GridColumnStyle>;
  now: Date;
  timestamps?: TimestampOptions;
  numbers?: NumberDisplayOptions;
};

export const GridStyleContext = createContext<GridStyle>({
  style: "classic",
  columns: new Map(),
  now: new Date(),
});
