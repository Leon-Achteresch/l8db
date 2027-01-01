import { ContextMenu as ContextMenuPrimitive } from "radix-ui";
import * as React from "react";
import { cn } from "@/lib/utils";
import { ContextMenuCollectContext } from "./context-menu-lazy";
import { ContextMenuPart } from "./context-menu-part";

export function ContextMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Separator>) {
  if (React.useContext(ContextMenuCollectContext)) return <ContextMenuPart kind="separator" />;
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className={cn("mx-1.5 my-1.25 h-px bg-foreground/8", className)}
      {...props}
    />
  );
}
