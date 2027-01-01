import { ContextMenu as ContextMenuPrimitive } from "radix-ui";
import * as React from "react";
import { ContextMenuCollectContext } from "./context-menu-lazy";

export function ContextMenuGroup({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Group>) {
  if (React.useContext(ContextMenuCollectContext)) return props.children;
  return <ContextMenuPrimitive.Group data-slot="context-menu-group" {...props} />;
}
