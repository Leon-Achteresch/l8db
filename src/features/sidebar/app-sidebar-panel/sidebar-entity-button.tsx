import { Link, useNavigate } from "@tanstack/react-router";
import { EyeIcon, TableIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { InvalidMarker } from "@/features/sidebar/invalid-marker";
import { useRouteActive } from "@/lib/hooks/use-route-active";
import { onLinkPress, onPress } from "@/lib/press";
import { cn } from "@/lib/utils";
import { EntityExpandButton } from "./entity-expand-button";
import { EntityStarButton } from "./entity-star-button";

export function SidebarEntityButton({
  entity,
  schema,
  name,
  first,
  invalid,
  pinned,
  schemaLabel,
  expanded,
  onToggleExpanded,
  onTogglePin,
  onOpenView,
  className,
  ...props
}: ComponentProps<"button"> & {
  entity: "table" | "view";
  schema: string;
  name: string;
  first: boolean;
  invalid: boolean;
  pinned: boolean;
  schemaLabel?: string;
  expanded?: boolean;
  onToggleExpanded?: () => void;
  onTogglePin: () => void;
  onOpenView: () => void;
}) {
  const navigate = useNavigate();
  const isActive = useRouteActive(
    entity === "view"
      ? "/_app/_workspace/view-editor/$schema/$view"
      : "/_app/_workspace/tables/$schema/$table",
    entity === "view" ? { schema, view: name } : { schema, table: name },
  );

  const expander = onToggleExpanded ? (
    <EntityExpandButton name={name} open={Boolean(expanded)} onToggle={onToggleExpanded} />
  ) : null;
  const label = schemaLabel ? (
    <span className="ml-auto max-w-1/2 shrink-0 truncate text-xs text-muted-foreground">
      {schemaLabel}
    </span>
  ) : null;

  if (entity === "view") {
    return (
      <div className="relative">
        {expander}
        <SidebarMenuButton
          {...props}
          isActive={isActive}
          className={cn(className, "pr-8", expander && "pl-6.5")}
          data-schema={schema}
          data-name={name}
          aria-expanded={expander ? Boolean(expanded) : undefined}
          {...onPress(onOpenView)}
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
      {expander}
      <SidebarMenuButton
        {...props}
        {...onLinkPress(() =>
          navigate({
            to: "/tables/$schema/$table",
            params: { schema, table: name },
            search: { type: entity },
          }),
        )}
        asChild
        isActive={isActive}
        className={cn(className, "pr-8", expander && "pl-6.5")}
      >
        <Link
          to="/tables/$schema/$table"
          preload="intent"
          preloadDelay={80}
          params={{ schema, table: name }}
          search={{ type: entity }}
          data-tour={first ? "sidebar-table" : undefined}
          data-schema={schema}
          data-name={name}
          aria-expanded={expander ? Boolean(expanded) : undefined}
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
