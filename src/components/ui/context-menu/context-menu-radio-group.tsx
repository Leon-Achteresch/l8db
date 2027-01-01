import { ContextMenu as ContextMenuPrimitive } from "radix-ui";
import * as React from "react";
import { ContextMenuCollectContext } from "./context-menu-lazy";
import { ContextMenuPart } from "./context-menu-part";

export function ContextMenuRadioGroup({
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.RadioGroup>) {
  if (React.useContext(ContextMenuCollectContext))
    return (
      <ContextMenuPart kind="radioGroup" value={props.value} onValueChange={props.onValueChange}>
        {props.children}
      </ContextMenuPart>
    );
  return <ContextMenuPrimitive.RadioGroup data-slot="context-menu-radio-group" {...props} />;
}
