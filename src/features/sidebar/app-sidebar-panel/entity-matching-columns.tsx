import { Link, useNavigate } from "@tanstack/react-router";
import { ColumnsIcon } from "lucide-react";
import { SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem } from "@/components/ui/sidebar";
import { onLinkPress, onPress } from "@/lib/press";

interface EntityMatchingColumnsProps {
  item: { schema: string; name: string; matchingColumns?: string[] };
  type: "table" | "view";
  onOpenView: () => void;
}

export function EntityMatchingColumns({ item, type, onOpenView }: EntityMatchingColumnsProps) {
  const navigate = useNavigate();
  if (!item.matchingColumns?.length) return null;
  return (
    <SidebarMenuSub>
      {item.matchingColumns.map((col) => (
        <SidebarMenuSubItem key={col}>
          {type === "view" ? (
            <SidebarMenuSubButton size="sm" asChild {...onPress(onOpenView)}>
              <button type="button" className="w-full">
                <ColumnsIcon className="text-muted-foreground" />
                <span className="truncate">{col}</span>
              </button>
            </SidebarMenuSubButton>
          ) : (
            <SidebarMenuSubButton
              size="sm"
              asChild
              {...onLinkPress(() =>
                navigate({
                  to: "/tables/$schema/$table",
                  params: { schema: item.schema, table: item.name },
                  search: { type, column: col },
                }),
              )}
            >
              <Link
                to="/tables/$schema/$table"
                params={{
                  schema: item.schema,
                  table: item.name,
                }}
                search={{ type, column: col }}
              >
                <ColumnsIcon className="text-muted-foreground" />
                <span className="truncate">{col}</span>
              </Link>
            </SidebarMenuSubButton>
          )}
        </SidebarMenuSubItem>
      ))}
    </SidebarMenuSub>
  );
}
