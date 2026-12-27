import { Columns2Icon } from "lucide-react";
import { SidebarSearchInput } from "@/components/sidebar-search-input";
import { Spinner } from "@/components/ui/spinner";
import { Toggle } from "@/components/ui/toggle";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SidebarQueryError } from "@/features/sidebar/sidebar-query-error";
import { useInSidebarTree } from "@/features/sidebar/sidebar-tree-context";
import { useActiveCapabilities } from "@/lib/db-selection";
import { usePaneTabTarget } from "@/lib/pane-tab-target";
import { SidebarEntityResults } from "./sidebar-entity-results";
import { SidebarPickResults } from "./sidebar-pick-results";
import { usePinnedFavorites } from "./use-pinned-favorites";
import { useSidebarEntityFilter } from "./use-sidebar-entity-filter";

export interface SidebarEntityListProps {
  items: { schema: string; name: string }[] | undefined;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  emptyMessage: string;
  type: "table" | "view";
}

export function SidebarEntityList({
  items: schemaItems,
  isLoading,
  isError,
  error,
  emptyMessage,
  type,
}: SidebarEntityListProps) {
  const inTree = useInSidebarTree();
  const items = usePinnedFavorites(schemaItems, type);
  const target = usePaneTabTarget();
  const { terms } = useActiveCapabilities();
  const current = target?.current;
  const {
    search,
    setSearch,
    searchIncludeColumns,
    setSearchIncludeColumns,
    regexEnabled,
    setRegexEnabled,
    regexError,
    filtered,
  } = useSidebarEntityFilter(items, type);

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 py-1 text-sm text-muted-foreground">
        <Spinner />
        {type === "table" ? "Lade Tabellen…" : "Lade Views…"}
      </div>
    );
  }

  if (isError) return <SidebarQueryError error={error} />;
  if (!items?.length) return <p className="py-1 text-sm text-muted-foreground">{emptyMessage}</p>;

  return (
    <div className="flex flex-col gap-2">
      {inTree ? null : (
        <div
          className="sticky top-0 z-10 flex items-center gap-1 bg-sidebar py-1"
          data-tour="sidebar-search"
        >
          <SidebarSearchInput
            placeholder={
              searchIncludeColumns
                ? type === "table"
                  ? `${terms.tables} & ${terms.columns}…`
                  : `Views & ${terms.columns}…`
                : type === "table"
                  ? `${terms.tables}…`
                  : "Views…"
            }
            value={search}
            onChange={setSearch}
            regexEnabled={regexEnabled}
            onRegexEnabledChange={(enabled) => setRegexEnabled("sidebar", enabled)}
            regexError={regexError}
          />
          <Tooltip>
            <TooltipTrigger asChild>
              <Toggle
                size="sm"
                variant="outline"
                pressed={searchIncludeColumns}
                onPressedChange={setSearchIncludeColumns}
                aria-label="Spalten in Suche einbeziehen"
                className="h-7 shrink-0 px-1.5"
              >
                <Columns2Icon className="size-3.5" />
              </Toggle>
            </TooltipTrigger>
            <TooltipContent side="top">
              {searchIncludeColumns ? "Spaltensuche deaktivieren" : "Spaltensuche aktivieren"}
            </TooltipContent>
          </Tooltip>
        </div>
      )}
      {target ? (
        <SidebarPickResults
          filtered={filtered ?? []}
          type={type}
          activeItem={
            current?.kind === "table" && (current.entityType ?? "table") === type
              ? `${current.schema}.${current.table}`
              : null
          }
          onPick={(schema, table) =>
            target.open({ kind: "table", schema, table, entityType: type })
          }
        />
      ) : (
        <SidebarEntityResults filtered={filtered ?? []} type={type} />
      )}
    </div>
  );
}
