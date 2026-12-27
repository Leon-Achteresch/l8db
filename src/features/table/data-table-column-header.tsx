import type { Column } from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide";
import { LinkIcon } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { useContext } from "react";
import { DataTableColumnProfile } from "@/features/table/data-table-column-profile";
import { DataTableHeaderName } from "@/features/table/data-table-header-name";
import { isQuietTableStyle } from "@/lib/table-style";
import { cn } from "@/lib/utils";
import { compactTypeName, type getColumnTypeInfo } from "./data-table/column-type-info";
import { GridStyleContext } from "./data-table/grid-style-context";
import { renderTypeIcon } from "./data-table/render-type-icon";
import { DataTableKeyIcon } from "./data-table-key-icon";
import type { TableRow } from "./data-table-types";

type Props = {
  name: string;
  column: Column<TableRow, unknown>;
  typeInfo: ReturnType<typeof getColumnTypeInfo>;
  isFk: boolean;
  fkTitle: string | undefined;
  isFetching: boolean;
};

export function DataTableColumnHeader({
  name,
  column,
  typeInfo,
  isFk,
  fkTitle,
  isFetching,
}: Props) {
  const gridStyle = useContext(GridStyleContext);
  const classic = gridStyle.style === "classic";
  const quiet = isQuietTableStyle(gridStyle.style);
  const striped = gridStyle.style === "striped";
  const columnStyle = gridStyle.columns.get(name);
  const sorted = column.getIsSorted();
  const typeTitle = column.columnDef.meta?.dataType ?? typeInfo.label;
  const sortButton = (
    <button
      type="button"
      onClick={column.getToggleSortingHandler()}
      disabled={isFetching || !column.getCanSort()}
      className={cn(
        "group flex items-center gap-1 rounded-sm py-0.5 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring cursor-pointer min-w-0 shrink",
        classic ? "px-1" : "px-0.5",
        quiet && columnStyle?.numeric && "-mr-0.5",
      )}
    >
      {isFk && !quiet && <LinkIcon className="size-3 shrink-0 text-blue-500" />}
      <DataTableHeaderName
        name={name}
        isFk={isFk && !quiet}
        className={striped ? "font-sans font-medium tracking-normal" : undefined}
      />
      <span
        className={cn(
          "shrink-0 text-muted-foreground transition-colors",
          quiet && columnStyle?.numeric && "order-first",
          !column.getCanSort()
            ? "hidden"
            : sorted
              ? "text-primary"
              : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
        )}
      >
        <MorphIcon
          icon={sorted === "asc" ? ArrowUp : sorted === "desc" ? ArrowDown : ArrowUpDown}
          className={cn("size-3", !sorted && "text-muted-foreground")}
        />
      </span>
    </button>
  );

  if (classic)
    return (
      <div className="flex items-center gap-2 w-full min-w-0 justify-start" title={fkTitle}>
        {sortButton}
        <div
          title={typeTitle}
          className="ml-auto flex min-w-0 shrink-[1000] items-center gap-1 font-mono text-[10px] leading-none whitespace-nowrap text-muted-foreground select-none"
        >
          {renderTypeIcon(typeInfo.iconName, "size-2.5 shrink-0")}
          <span className="min-w-0 truncate">
            {compactTypeName(column.columnDef.meta?.dataType) ?? typeInfo.label}
          </span>
        </div>
      </div>
    );

  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5" title={fkTitle}>
      <div
        className={cn(
          "flex w-full min-w-0 items-center gap-1.5",
          columnStyle?.numeric && "justify-end",
        )}
      >
        {quiet ? (
          <DataTableKeyIcon primaryKey={columnStyle?.primaryKey ?? false} isFk={isFk} />
        ) : (
          <span
            title={typeTitle}
            className="flex shrink-0 items-center text-muted-foreground select-none"
          >
            {renderTypeIcon(typeInfo.iconName, "size-2.5")}
          </span>
        )}
        {sortButton}
      </div>
      {gridStyle.style === "focus" && (
        <span
          title={typeTitle}
          className={cn(
            "-mt-1.5 truncate px-0.5 font-mono text-[10px] leading-3 font-normal text-muted-foreground select-none",
            columnStyle?.numeric && "px-0 text-right",
          )}
        >
          {compactTypeName(column.columnDef.meta?.dataType) ?? typeInfo.label}
        </span>
      )}
      {columnStyle?.profile ? (
        <DataTableColumnProfile
          profile={columnStyle.profile}
          temporal={columnStyle.kind === "date"}
        />
      ) : null}
    </div>
  );
}
