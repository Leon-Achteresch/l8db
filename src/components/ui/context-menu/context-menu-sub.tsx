import { ContextMenu as ContextMenuPrimitive } from "radix-ui";
import * as React from "react";
import { ContextMenuCollectContext } from "./context-menu-lazy";
import { ContextMenuPart } from "./context-menu-part";

export function ContextMenuSub({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Sub>) {
  if (React.useContext(ContextMenuCollectContext))
    return <ContextMenuPart kind="sub">{props.children}</ContextMenuPart>;
  return <ContextMenuPrimitive.Sub data-slot="context-menu-sub" {...props} />;
}
