import { SidebarMenuSub } from "@/components/ui/sidebar";
import { Spinner } from "@/components/ui/spinner";
import { SidebarQueryError } from "@/features/sidebar/sidebar-query-error";
import { ColumnRow } from "./column-row";
import { useTableColumns } from "./use-table-columns";

export function EntityColumns({
  schema,
  name,
  entity,
}: {
  schema: string;
  name: string;
  entity: "table" | "view";
}) {
  const { columns, isLoading, isError, error } = useTableColumns(schema, name);
  if (isError) return <SidebarQueryError error={error} />;
  return (
    <SidebarMenuSub className="mr-0 pr-0 pl-1.5">
      {isLoading ? (
        <li className="flex h-6 items-center px-2">
          <Spinner className="size-3" />
        </li>
      ) : (
        columns.map((column) => (
          <ColumnRow
            key={column.name}
            schema={schema}
            table={name}
            entity={entity}
            column={column}
          />
        ))
      )}
    </SidebarMenuSub>
  );
}
