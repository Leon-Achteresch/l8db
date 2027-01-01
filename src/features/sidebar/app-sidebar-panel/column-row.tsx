import { Link, useNavigate } from "@tanstack/react-router";
import { KeyRoundIcon, LinkIcon, MinusIcon } from "lucide-react";
import { SidebarMenuSubButton, SidebarMenuSubItem } from "@/components/ui/sidebar";
import { compactTypeName } from "@/features/table/data-table/column-type-info";
import { onLinkPress } from "@/lib/press";
import { cn } from "@/lib/utils";
import type { SidebarColumn } from "./use-table-columns";

export function ColumnRow({
  schema,
  table,
  entity,
  column,
}: {
  schema: string;
  table: string;
  entity: "table" | "view";
  column: SidebarColumn;
}) {
  const navigate = useNavigate();
  const Icon = column.primary ? KeyRoundIcon : column.target ? LinkIcon : MinusIcon;
  const title = [
    `${column.name} ${column.type}${column.required ? " NOT NULL" : ""}`,
    column.primary && "Primärschlüssel",
    column.target && `→ ${column.target}`,
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <SidebarMenuSubItem>
      <SidebarMenuSubButton
        size="sm"
        asChild
        title={title}
        {...onLinkPress(() =>
          navigate({
            to: "/tables/$schema/$table",
            params: { schema, table },
            search: { type: entity, column: column.name },
          }),
        )}
      >
        <Link
          to="/tables/$schema/$table"
          params={{ schema, table }}
          search={{ type: entity, column: column.name }}
        >
          <Icon
            className={cn(
              "size-3!",
              column.primary
                ? "text-amber-500!"
                : column.target
                  ? "text-sky-500!"
                  : "text-muted-foreground/50!",
            )}
          />
          <span className={cn("min-w-0 truncate", column.primary && "font-medium")}>
            {column.name}
          </span>
          <span className="ml-auto max-w-1/2 shrink-0 truncate pl-2 font-mono text-[11px] text-muted-foreground">
            {compactTypeName(column.type) ?? column.type.toLowerCase()}
          </span>
        </Link>
      </SidebarMenuSubButton>
    </SidebarMenuSubItem>
  );
}
