import { ContextMenu as ContextMenuPrimitive } from "radix-ui";
import * as React from "react";
import { ContextMenuCollectContext } from "./context-menu-lazy";

export function ContextMenuPortal({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Portal>) {
  if (React.useContext(ContextMenuCollectContext)) return props.children;
  return <ContextMenuPrimitive.Portal data-slot="context-menu-portal" {...props} />;
}
