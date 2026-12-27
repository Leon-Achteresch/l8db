import { Link } from "@tanstack/react-router";
import { EyeIcon, TableIcon } from "lucide-react";
import type { ComponentProps, MouseEvent } from "react";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { InvalidMarker } from "@/features/sidebar/invalid-marker";
import { useRouteActive } from "@/lib/hooks/use-route-active";
import { EntityStarButton } from "./entity-star-button";

export function SidebarEntityButton({
  entity,
  schema,
  name,
  first,
  invalid,
  pinned,
  schemaLabel,
  onTogglePin,
  onOpenView,
  onClick,
  ...props
}: ComponentProps<"button"> & {
  entity: "table" | "view";
  schema: string;
  name: string;
  first: boolean;
  invalid: boolean;
  pinned: boolean;
  schemaLabel?: string;
  onTogglePin: () => void;
  onOpenView: () => void;
}) {
  const isActive = useRouteActive(
    entity === "view"
      ? "/_app/_workspace/view-editor/$schema/$view"
      : "/_app/_workspace/tables/$schema/$table",
    entity === "view" ? { schema, view: name } : { schema, table: name },
  );

  const label = schemaLabel ? (
    <span className="ml-auto max-w-1/2 shrink-0 truncate text-xs text-muted-foreground">
      {schemaLabel}
    </span>
  ) : null;

  if (entity === "view") {
    return (
      <div className="relative">
        <SidebarMenuButton
          {...props}
          isActive={isActive}
          className="pr-8"
          onClick={(event: MouseEvent<HTMLButtonElement>) => {
            onClick?.(event);
            onOpenView();
          }}
        >
          <EyeIcon className="text-muted-foreground" />
          <span className="truncate">{name}</span>
          {label}
          {invalid ? <InvalidMarker /> : null}
        </SidebarMenuButton>
        <EntityStarButton pinned={pinned} onToggle={onTogglePin} />
      </div>
    );
  }

  return (
    <div className="relative">
      <SidebarMenuButton {...props} onClick={onClick} asChild isActive={isActive} className="pr-8">
        <Link
          to="/tables/$schema/$table"
          preload="intent"
          preloadDelay={80}
          params={{ schema, table: name }}
          search={{ type: entity }}
          data-tour={first ? "sidebar-table" : undefined}
          data-schema={schema}
          data-name={name}
        >
          <TableIcon className="text-muted-foreground" />
          <span className="truncate">{name}</span>
          {label}
        </Link>
      </SidebarMenuButton>
      <EntityStarButton pinned={pinned} onToggle={onTogglePin} />
    </div>
  );
}
